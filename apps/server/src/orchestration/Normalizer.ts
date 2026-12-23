import { hasDuplicateQueuedAttachments } from "@notcodex/shared/waitingRuns";
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  type ChatAttachment,
  type UploadChatAttachment,
  type ClientOrchestrationCommand,
  type IsoDateTime,
  type OrchestrationCommand,
  OrchestrationDispatchCommandError,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@notcodex/contracts";

import {
  createAttachmentId,
  planAttachmentClaim,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import type {
  CommandDispatchResult,
  OrchestrationEngineShape,
} from "./Services/OrchestrationEngine.ts";
import { ServerConfig } from "../config.ts";
import { parseBase64DataUrl } from "../imageMime.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

export const canonicalizeClientCommandTimestamps = (
  command: ClientOrchestrationCommand,
  receivedAt: IsoDateTime,
): ClientOrchestrationCommand => {
  const canonicalCommand =
    "createdAt" in command
      ? {
          ...command,
          createdAt: receivedAt,
        }
      : command;

  if (canonicalCommand.type !== "thread.turn.start" || !canonicalCommand.bootstrap?.createThread) {
    return canonicalCommand;
  }

  return {
    ...canonicalCommand,
    bootstrap: {
      ...canonicalCommand.bootstrap,
      createThread: {
        ...canonicalCommand.bootstrap.createThread,
        createdAt: receivedAt,
      },
    },
  };
};

const removeClaimedAttachmentPaths = Effect.fn("Normalizer.removeClaimedAttachmentPaths")(
  function* (attachmentPaths: ReadonlyArray<string>) {
    if (attachmentPaths.length === 0) {
      return;
    }
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(
      attachmentPaths,
      (attachmentPath) =>
        fileSystem.remove(attachmentPath, { force: true }).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Failed to remove an unclaimed attachment copy.", {
              attachmentPath,
              cause,
            }),
          ),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: 1 },
    );
  },
);

// Copying a pending upload assigns a fresh ID every time. Compare retries
// by their original ordered inputs without storing pending IDs or image data.
function attachmentSourceHash(attachments: readonly (ChatAttachment | UploadChatAttachment)[]) {
  const hash = NodeCrypto.createHash("sha256");
  for (const attachment of attachments) {
    for (const field of [
      attachment.type,
      attachment.name,
      attachment.mimeType,
      String(attachment.sizeBytes),
      "dataUrl" in attachment ? "inline" : "stored",
      "dataUrl" in attachment ? attachment.dataUrl : attachment.id,
    ]) {
      hash.update(String(Buffer.byteLength(field)) + ":").update(field);
    }
  }
  return hash.digest("hex");
}

export const normalizeDispatchCommand = (command: ClientOrchestrationCommand) =>
  Effect.gen(function* () {
    const receivedAt = DateTime.formatIso(yield* DateTime.now);
    const canonicalCommand = canonicalizeClientCommandTimestamps(command, receivedAt);
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const serverConfig = yield* ServerConfig;
    const workspacePaths = yield* WorkspacePaths.WorkspacePaths;

    const normalizeProjectWorkspaceRoot = (workspaceRoot: string) =>
      workspacePaths.normalizeWorkspaceRoot(workspaceRoot).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationDispatchCommandError({
              message: cause.message,
            }),
        ),
      );

    const normalizeProjectWorkspaceRootForCreate = (
      workspaceRoot: string,
      createIfMissing: boolean | undefined,
    ) =>
      workspacePaths
        .normalizeWorkspaceRoot(workspaceRoot, {
          createIfMissing: createIfMissing === true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationDispatchCommandError({
                message: cause.message,
              }),
          ),
        );

    if (canonicalCommand.type === "project.create") {
      return {
        ...canonicalCommand,
        workspaceRoot: yield* normalizeProjectWorkspaceRootForCreate(
          canonicalCommand.workspaceRoot,
          canonicalCommand.createWorkspaceRootIfMissing,
        ),
        createWorkspaceRootIfMissing: canonicalCommand.createWorkspaceRootIfMissing === true,
      } satisfies OrchestrationCommand;
    }

    if (
      canonicalCommand.type === "project.meta.update" &&
      canonicalCommand.workspaceRoot !== undefined
    ) {
      return {
        ...canonicalCommand,
        workspaceRoot: yield* normalizeProjectWorkspaceRoot(canonicalCommand.workspaceRoot),
      } satisfies OrchestrationCommand;
    }

    if (
      canonicalCommand.type !== "thread.turn.start" &&
      canonicalCommand.type !== "message.dispatch" &&
      (canonicalCommand.type !== "queued-run.edit" || canonicalCommand.attachments === undefined)
    ) {
      return canonicalCommand as OrchestrationCommand;
    }

    const claimedAttachmentPaths: string[] = [];
    const inputs =
      canonicalCommand.type === "thread.turn.start"
        ? canonicalCommand.message.attachments
        : (canonicalCommand.attachments ?? []);
    if (canonicalCommand.type === "queued-run.edit" && hasDuplicateQueuedAttachments(inputs)) {
      return yield* new OrchestrationDispatchCommandError({
        message: "A queued attachment cannot be added twice.",
      });
    }
    const normalizedAttachments = yield* Effect.forEach(
      inputs,
      (attachment) =>
        Effect.gen(function* () {
          if (!("dataUrl" in attachment)) {
            if (
              canonicalCommand.type === "queued-run.edit" &&
              parseThreadSegmentFromAttachmentId(attachment.id) !==
                PENDING_ATTACHMENT_THREAD_SEGMENT
            ) {
              // Exact message ownership is rechecked inside the commit transaction.
              const path = resolveAttachmentPath({
                attachmentsDir: serverConfig.attachmentsDir,
                attachment,
              });
              const segment = parseThreadSegmentFromAttachmentId(attachment.id);
              if (
                !segment ||
                segment !== toSafeThreadAttachmentSegment(canonicalCommand.threadId) ||
                !path
              ) {
                return yield* new OrchestrationDispatchCommandError({
                  message: "Invalid attachment for this queued message.",
                });
              }
              const file = yield* fileSystem.stat(path).pipe(Effect.orElseSucceed(() => null));
              if (!file || file.type !== "File" || Number(file.size) !== attachment.sizeBytes) {
                return yield* new OrchestrationDispatchCommandError({
                  message: "Queued attachment is missing or has changed.",
                });
              }
              return attachment;
            }
            const claim = planAttachmentClaim({
              attachmentsDir: serverConfig.attachmentsDir,
              threadId: canonicalCommand.threadId,
              attachmentId: attachment.id,
            });
            if (!claim.ok) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Attachment '${attachment.name}' cannot be sent: ${claim.reason}.`,
              });
            }

            const info = yield* fileSystem.stat(claim.currentPath).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationDispatchCommandError({
                    message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
                    cause,
                  }),
              ),
            );
            if (Number(info.size) !== attachment.sizeBytes) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Attachment '${attachment.name}' cannot be sent: stored size does not match.`,
              });
            }

            const normalizedAttachment = {
              ...attachment,
              id: claim.finalId,
              mimeType: attachment.mimeType.toLowerCase(),
            };
            const expectedPath = resolveAttachmentPath({
              attachmentsDir: serverConfig.attachmentsDir,
              attachment: normalizedAttachment,
            });
            if (expectedPath !== claim.finalPath) {
              return yield* new OrchestrationDispatchCommandError({
                message: `Attachment '${attachment.name}' cannot be sent: attachment type does not match the upload.`,
              });
            }

            // Keep the pending copy until the turn succeeds. A failed thread
            // bootstrap can then retry with a fresh thread id. A copy, not a
            // hard link: an agent editing the delivered file in place must not
            // mutate the retry source.
            yield* fileSystem.copyFile(claim.currentPath, claim.finalPath).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationDispatchCommandError({
                    message: `Failed to claim attachment '${attachment.name}' for this thread.`,
                    cause,
                  }),
              ),
            );
            claimedAttachmentPaths.push(claim.finalPath);

            return normalizedAttachment;
          }

          const parsed = parseBase64DataUrl(attachment.dataUrl);
          if (!parsed || !parsed.mimeType.startsWith("image/")) {
            return yield* new OrchestrationDispatchCommandError({
              message: `Invalid image attachment payload for '${attachment.name}'.`,
            });
          }

          const bytes = Buffer.from(parsed.base64, "base64");
          if (bytes.byteLength === 0 || bytes.byteLength > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
            return yield* new OrchestrationDispatchCommandError({
              message: `Image attachment '${attachment.name}' is empty or too large.`,
            });
          }

          const attachmentId = createAttachmentId(canonicalCommand.threadId);
          if (!attachmentId) {
            return yield* new OrchestrationDispatchCommandError({
              message: "Failed to create a safe attachment id.",
            });
          }

          const persistedAttachment = {
            type: "image" as const,
            id: attachmentId,
            name: attachment.name,
            mimeType: parsed.mimeType.toLowerCase(),
            sizeBytes: bytes.byteLength,
          };

          const attachmentPath = resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment: persistedAttachment,
          });
          if (!attachmentPath) {
            return yield* new OrchestrationDispatchCommandError({
              message: `Failed to resolve persisted path for '${attachment.name}'.`,
            });
          }

          yield* fileSystem.makeDirectory(path.dirname(attachmentPath), { recursive: true }).pipe(
            Effect.mapError(
              () =>
                new OrchestrationDispatchCommandError({
                  message: `Failed to create attachment directory for '${attachment.name}'.`,
                }),
            ),
          );
          // No event refers to this new file if a later attachment fails.
          claimedAttachmentPaths.push(attachmentPath);
          yield* fileSystem.writeFile(attachmentPath, bytes).pipe(
            Effect.mapError(
              () =>
                new OrchestrationDispatchCommandError({
                  message: `Failed to persist attachment '${attachment.name}'.`,
                }),
            ),
          );

          return persistedAttachment;
        }),
      { concurrency: 1 },
    ).pipe(Effect.tapError(() => removeClaimedAttachmentPaths(claimedAttachmentPaths)));

    if (canonicalCommand.type === "queued-run.edit") {
      return {
        ...canonicalCommand,
        attachments: normalizedAttachments,
        attachmentClaims: {
          sourceHash: attachmentSourceHash(inputs),
          ids: normalizedAttachments.flatMap((item, index) => {
            const original = inputs[index]!;
            return "dataUrl" in original || original.id !== item.id ? [item.id] : [];
          }),
        },
      } satisfies OrchestrationCommand;
    }
    if (canonicalCommand.type === "message.dispatch")
      return {
        ...canonicalCommand,
        attachments: normalizedAttachments,
      } satisfies OrchestrationCommand;
    return {
      ...canonicalCommand,
      message: {
        ...canonicalCommand.message,
        attachments: normalizedAttachments,
      },
    } satisfies OrchestrationCommand;
  });

// The temporary upload may have expired since a previous dispatch. A failed
// claim can only replay a persisted result, never start a new turn with raw IDs.
export const normalizeOrReplayDispatch = Effect.fn("Normalizer.normalizeOrReplayDispatch")(
  function* (
    command: ClientOrchestrationCommand,
    engine: Pick<OrchestrationEngineShape, "replayCommand">,
  ) {
    const normalized = yield* Effect.result(normalizeDispatchCommand(command));
    if (normalized._tag === "Success") return { command: normalized.success } as const;
    if (command.type === "queued-run.edit" && command.attachments !== undefined) {
      // The accepted edit can outlive both the pending upload and files subsequently removed.
      const replay = yield* engine.replayCommand({
        ...command,
        attachments: [],
        attachmentClaims: { sourceHash: attachmentSourceHash(command.attachments), ids: [] },
      });
      if (replay) return { sequence: replay.sequence } as const;
    }
    if (command.type === "message.dispatch" && command.attachments.length > 0) {
      // Replay checks the command, thread, message and dispatch mode. Never
      // let unnormalized inline payloads cross the durable command boundary.
      const replay = yield* engine.replayCommand({ ...command, attachments: [] });
      if (replay) return { sequence: replay.sequence } as const;
    }
    return yield* normalized.failure;
  },
);

export const cleanupUncommittedAttachments = Effect.fn("Normalizer.cleanupUncommittedAttachments")(
  function* (
    command: ClientOrchestrationCommand,
    normalizedCommand: OrchestrationCommand,
    reason: "rejected" | "replayed" = "rejected",
  ) {
    if (
      (command.type !== "thread.turn.start" &&
        command.type !== "message.dispatch" &&
        command.type !== "queued-run.edit") ||
      (normalizedCommand.type !== "thread.turn.start" &&
        normalizedCommand.type !== "message.dispatch" &&
        normalizedCommand.type !== "queued-run.edit")
    )
      return;
    const originalAttachments =
      command.type === "thread.turn.start"
        ? command.message.attachments
        : (command.attachments ?? []);
    const normalizedAttachments =
      normalizedCommand.type === "thread.turn.start"
        ? normalizedCommand.message.attachments
        : (normalizedCommand.attachments ?? []);

    const serverConfig = yield* ServerConfig;
    const claimedPaths: string[] = [];
    for (const [index, attachment] of normalizedAttachments.entries()) {
      const original = originalAttachments[index];
      if (
        !original ||
        ("dataUrl" in original
          ? command.type === "thread.turn.start" && reason !== "replayed"
          : parseThreadSegmentFromAttachmentId(original.id) !== PENDING_ATTACHMENT_THREAD_SEGMENT)
      ) {
        continue;
      }

      const claimedPath = resolveAttachmentPath({
        attachmentsDir: serverConfig.attachmentsDir,
        attachment,
      });
      if (claimedPath) {
        claimedPaths.push(claimedPath);
      }
    }
    yield* removeClaimedAttachmentPaths(claimedPaths);
  },
);

// Normalization creates fresh files before the engine can look up a receipt.
// Replays keep the files referenced by the original event. Keep this metadata
// private so both transports still acknowledge the same sequence on a retry.
export const dispatchWithAttachmentCleanup = <E, R>(
  command: ClientOrchestrationCommand,
  normalized: OrchestrationCommand,
  dispatch: Effect.Effect<CommandDispatchResult, E, R>,
) => {
  return dispatch.pipe(
    Effect.tapError(() => cleanupUncommittedAttachments(command, normalized)),
    Effect.tap((result) =>
      result.replayed
        ? cleanupUncommittedAttachments(command, normalized, "replayed")
        : Effect.void,
    ),
    Effect.map(({ sequence }) => ({ sequence })),
  );
};
