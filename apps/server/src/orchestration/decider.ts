import { updateSkillSwitch } from "@notcodex/shared/serverSettings";
import {
  matchesLinkedPullRequestUrl,
  threadPullRequests,
  visibleThreadPullRequest,
} from "@notcodex/shared/sourceControl";
import { worktreeResumeNotice, type WorktreeHandoff } from "../orchestration-v2/WorktreeHandoff.ts";
import type { ThreadControlState } from "../orchestration-v2/RunProjection.ts";
import { withEventBase } from "./eventBase.ts";
import { dispatchMessage, threadActivityEvents } from "../orchestration-v2/ThreadMessageIntake.ts";
import {
  type ModelSelection,
  type MessageId,
  type TurnId,
  type ThreadId,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";

import { OrchestrationCommandInvariantError } from "./Errors.ts";
import {
  listThreadsByProjectId,
  requireActiveProjectWorkspaceRootAbsent,
  requireProject,
  requireProjectAbsent,
  requireThread,
  requireThreadArchived,
  requireThreadAbsent,
  requireThreadNotArchived,
} from "./commandInvariants.ts";
import { projectEvent } from "./projector.ts";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

// Session adoption takes seconds; a user message still unadopted after this
// window is a failed/stale start, not pending work. Mirrors the client's
// QUEUED_TURN_START_GRACE_MS in client-runtime threadSettled.ts.
const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1_000;

/**
 * Blocked-on-you work derived from the thread's retained activities: an
 * approval or user-input request with no later resolution for the same
 * requestId. The server-side twin of the shell's hasPendingApprovals /
 * hasPendingUserInput flags, which the decider read model does not carry.
 * The clearing rules MUST match ProjectionPipeline's pending accounting —
 * resolved activities always clear, respond.failed clears only when the
 * failure detail marks the request stale/unknown — or settle would be
 * rejected on threads whose shell flags read as clear.
 */
function isStaleRequestFailureDetail(payload: Record<string, unknown> | null): boolean {
  const detail = typeof payload?.detail === "string" ? payload.detail.toLowerCase() : null;
  if (detail === null) return false;
  return (
    detail.includes("stale pending approval request") ||
    detail.includes("unknown pending approval request") ||
    detail.includes("unknown pending permission request") ||
    detail.includes("stale pending user-input request") ||
    detail.includes("unknown pending user-input request") ||
    detail.includes("unknown pending user input request") ||
    detail.includes("unknown pending codex user input request")
  );
}

// Scans the read model's activities, which the projector caps at the most
// recent 500. That bound is safe here: an OPEN approval/user-input request
// blocks its turn, so the thread cannot accumulate hundreds of later
// activities while one is outstanding — a request that has scrolled out of
// the window is one whose turn kept running, i.e. it was resolved or went
// stale. (The projection pipeline's pendingApprovalCount reads the same
// capped stream and stays consistent with this view.)
function hasOpenBlockingRequest(thread: {
  readonly activities: ReadonlyArray<{ readonly kind: string; readonly payload: unknown }>;
}): boolean {
  const openRequestIds = new Set<string>();
  for (const activity of thread.activities) {
    const payload =
      typeof activity.payload === "object" && activity.payload !== null
        ? (activity.payload as Record<string, unknown>)
        : null;
    const requestId = typeof payload?.requestId === "string" ? payload.requestId : null;
    if (requestId === null) continue;
    if (activity.kind === "approval.requested" || activity.kind === "user-input.requested") {
      openRequestIds.add(requestId);
    } else if (activity.kind === "approval.resolved" || activity.kind === "user-input.resolved") {
      openRequestIds.delete(requestId);
    } else if (
      (activity.kind === "provider.approval.respond.failed" ||
        activity.kind === "provider.user-input.respond.failed") &&
      isStaleRequestFailureDetail(payload)
    ) {
      openRequestIds.delete(requestId);
    }
  }
  return openRequestIds.size > 0;
}

/**
 * A queued turn start — a user message no turn has picked up yet — is work
 * in flight even though session is still null (turn.start emits
 * message-sent + turn-start-requested; the session arrives later). Detection
 * mirrors the client's hasQueuedTurnStart: the newest user message is
 * strictly newer than every latestTurn timestamp (adoption stamps the new
 * turn's requestedAt with the message time, clearing this), and only within
 * the adoption grace window — historical threads whose last user message
 * postdates their turn timestamps (older-server data, mid-turn messages)
 * must not be blocked forever. A failed session start (status "error")
 * clears the block immediately.
 *
 * The age check is bounded on BOTH sides: message timestamps are
 * client-supplied, so a client clock ahead of the server yields a negative
 * age. Without the lower bound that negative age satisfies `<= grace` for
 * as long as the skew lasts, extending the block far past the intended two
 * minutes.
 */
function threadHasQueuedTurnStart(
  thread: {
    readonly messages: ReadonlyArray<{ readonly role: string; readonly createdAt: string }>;
    readonly latestTurn: {
      readonly requestedAt: string;
      readonly startedAt: string | null;
      readonly completedAt: string | null;
    } | null;
    readonly session: { readonly status: string } | null;
  },
  occurredAt: string,
  control?: ThreadControlState,
): boolean {
  // An orphaned immediate start becomes dismissible on session failure. An
  // explicit wait still belongs to the user, even after that failure.
  if (control?.hasWaitingRun) return true;
  if (control?.hasQueuedRun !== undefined)
    return thread.session?.status !== "error" && control.hasQueuedRun;
  const latestUserMessageAtMs = thread.messages.reduce(
    (latest, message) =>
      message.role === "user" ? Math.max(latest, Date.parse(message.createdAt)) : latest,
    Number.NEGATIVE_INFINITY,
  );
  const latestTurnAtMs =
    thread.latestTurn === null
      ? Number.NEGATIVE_INFINITY
      : Math.max(
          ...[
            thread.latestTurn.requestedAt,
            thread.latestTurn.startedAt,
            thread.latestTurn.completedAt,
          ].map((candidate) =>
            candidate == null ? Number.NEGATIVE_INFINITY : Date.parse(candidate),
          ),
        );
  const queuedAgeMs = Date.parse(occurredAt) - latestUserMessageAtMs;
  return (
    thread.session?.status !== "error" &&
    Number.isFinite(latestUserMessageAtMs) &&
    latestUserMessageAtMs > latestTurnAtMs &&
    Math.abs(queuedAgeMs) <= QUEUED_TURN_START_GRACE_MS
  );
}

type PlannedOrchestrationEvent = Omit<OrchestrationEvent, "sequence">;

type DecideOrchestrationCommandResult =
  | PlannedOrchestrationEvent
  | ReadonlyArray<PlannedOrchestrationEvent>;

function workspaceIsBusy(
  thread: OrchestrationReadModel["threads"][number],
  control?: ThreadControlState,
) {
  return (
    thread.session?.status === "starting" ||
    thread.session?.status === "running" ||
    thread.session?.activeTurnId != null ||
    control?.hasActiveRun ||
    control?.hasMaintenanceTurn ||
    control?.hasWaitingRun ||
    control?.hasQueuedRun ||
    (control?.hasOpenRequest ?? hasOpenBlockingRequest(thread))
  );
}

const workspaceChange = Effect.fn("workspaceChange")(function* (
  command: Extract<
    OrchestrationCommand,
    { type: "thread.workspace.move" | "project.workspace.repair" }
  >,
  thread: OrchestrationReadModel["threads"][number],
  updatedAt: string,
  movePath?: string,
) {
  const worktreePath = command.type === "thread.workspace.move" ? command.worktreePath : null;
  return {
    ...(yield* withEventBase({
      aggregateKind: "thread",
      aggregateId: thread.id,
      occurredAt: updatedAt,
      commandId: command.commandId,
    })),
    type: "thread.meta-updated" as const,
    payload: {
      threadId: thread.id,
      workspaceMove: {
        projectId: command.projectId,
        worktreePath,
        expectedProjectId: thread.projectId,
        expectedWorktreePath: thread.worktreePath,
      },
      worktreePath: worktreePath === null ? null : (movePath ?? worktreePath),
      branch: null,
      linkedPullRequest: null,
      pullRequestDiscovery: null,
      updatedAt,
    },
  };
});

const createThreadEvent = Effect.fn("createThreadEvent")(function* (
  command: Extract<OrchestrationCommand, { type: "thread.create" }>,
  readModel: OrchestrationReadModel,
) {
  yield* requireProject({
    readModel,
    command,
    projectId: command.projectId,
  });
  yield* requireThreadAbsent({
    readModel,
    command,
    threadId: command.threadId,
  });
  return {
    ...(yield* withEventBase({
      aggregateKind: "thread",
      aggregateId: command.threadId,
      occurredAt: command.createdAt,
      commandId: command.commandId,
    })),
    type: "thread.created" as const,
    payload: {
      threadId: command.threadId,
      projectId: command.projectId,
      title: command.title,
      modelSelection: command.modelSelection,
      runtimeMode: command.runtimeMode,
      interactionMode: command.interactionMode,
      branch: command.branch,
      worktreePath: command.worktreePath,
      createdAt: command.createdAt,
      updatedAt: command.createdAt,
    },
  };
});

const decideCommandSequence = Effect.fn("decideCommandSequence")(function* ({
  commands,
  readModel,
}: {
  readonly commands: ReadonlyArray<OrchestrationCommand>;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  ReadonlyArray<PlannedOrchestrationEvent>,
  OrchestrationCommandInvariantError | PlatformError.PlatformError,
  Crypto.Crypto
> {
  let nextReadModel = readModel;
  let nextSequence = readModel.snapshotSequence;
  const plannedEvents: PlannedOrchestrationEvent[] = [];

  for (const nextCommand of commands) {
    const decided = yield* decideOrchestrationCommand({
      command: nextCommand,
      inSequence: true,
      readModel: nextReadModel,
    });
    const nextEvents = Array.isArray(decided) ? decided : [decided];
    for (const nextEvent of nextEvents) {
      plannedEvents.push(nextEvent);
      nextSequence += 1;
      nextReadModel = yield* projectEvent(nextReadModel, {
        ...nextEvent,
        sequence: nextSequence,
      }).pipe(Effect.orDie);
    }
  }

  return plannedEvents;
});

export const decideOrchestrationCommand = Effect.fn("decideOrchestrationCommand")(function* ({
  command,
  readModel,
  control,
  autoSettlementAt,
  waitingMessage,
  promotion,
  parkSteer,
  preparationRequest,
  launchPath,
  movePath,
  sideChatTurnId,
  handoff,
  agentPullRequest,
  inSequence,
  sideChatControls,
}: {
  readonly autoSettlementAt?: string | undefined;
  readonly agentPullRequest?: boolean;
  readonly inSequence?: boolean;
  readonly sideChatControls?: ReadonlyMap<ThreadId, ThreadControlState | undefined> | undefined;
  readonly sideChatTurnId?: TurnId | null | undefined;
  readonly parkSteer?: boolean | undefined;
  readonly movePath?: string | undefined;
  readonly handoff?: (WorktreeHandoff & { resume: ModelSelection | undefined }) | undefined;
  readonly launchPath?: string | undefined;
  readonly preparationRequest?:
    | Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>["payload"]
    | undefined;
  readonly promotion?:
    | Extract<OrchestrationEvent, { type: "thread.message-sent" }>["payload"]
    | undefined;
  readonly waitingMessage?: { messageId: MessageId; createdAt: string } | undefined;
  readonly control?: ThreadControlState | undefined;
  readonly command: OrchestrationCommand;
  readonly readModel: OrchestrationReadModel;
}): Effect.fn.Return<
  DecideOrchestrationCommandResult,
  OrchestrationCommandInvariantError | PlatformError.PlatformError,
  Crypto.Crypto
> {
  // Parent first so unarchive can distinguish an earlier independent archive.
  // Project deletion already sequences every thread in the project.
  if (
    !inSequence &&
    (command.type === "thread.archive" ||
      command.type === "thread.unarchive" ||
      command.type === "thread.delete")
  ) {
    const parent = yield* requireThread({ readModel, command, threadId: command.threadId });
    const children = readModel.threads.filter((thread) => {
      if (thread.sideChatOf?.threadId !== parent.id || thread.deletedAt !== null) return false;
      if (command.type === "thread.delete") return true;
      if (command.type === "thread.archive")
        return (
          thread.archivedAt === null && !workspaceIsBusy(thread, sideChatControls?.get(thread.id))
        );
      return (
        thread.archivedAt !== null &&
        parent.archivedAt !== null &&
        thread.archivedAt >= parent.archivedAt
      );
    });
    if (children.length)
      return yield* decideCommandSequence({
        readModel,
        commands: [command, ...children.map((child) => ({ ...command, threadId: child.id }))],
      });
  }
  switch (command.type) {
    case "project.create": {
      yield* requireProjectAbsent({
        readModel,
        command,
        projectId: command.projectId,
      });
      yield* requireActiveProjectWorkspaceRootAbsent({
        readModel,
        command,
        workspaceRoot: command.workspaceRoot,
        exceptProjectId: command.projectId,
      });

      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "project.created",
        payload: {
          projectId: command.projectId,
          title: command.title,
          workspaceRoot: command.workspaceRoot,
          defaultModelSelection: command.defaultModelSelection ?? null,
          faviconPath: null,
          scripts: [],
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "project.workspace.repair": {
      const project = yield* requireProject({ readModel, command, projectId: command.projectId });
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (
        project.deletedAt !== null ||
        project.workspaceRoot !== command.expectedMissingWorkspaceRoot
      )
        return yield* reject("The project folder changed. Refresh and try again.");
      if (!movePath) return yield* reject("The destination folder is unavailable.");
      yield* requireActiveProjectWorkspaceRootAbsent({
        readModel,
        command,
        workspaceRoot: movePath,
        exceptProjectId: project.id,
      });
      const updatedAt = yield* nowIso;
      const events: PlannedOrchestrationEvent[] = [];
      for (const thread of listThreadsByProjectId(readModel, project.id)) {
        if (thread.deletedAt !== null || thread.worktreePath !== null) continue;
        if (workspaceIsBusy(thread))
          return yield* reject(
            "Finish active work in “" + thread.title + "” before changing the project folder.",
          );
        events.push(yield* workspaceChange(command, thread, updatedAt));
      }
      // The final event belongs to the receipt's aggregate. The original
      // paths permit replay even if the destination symlink later changes.
      events.push({
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: project.id,
          occurredAt: updatedAt,
          commandId: command.commandId,
        })),
        type: "project.meta-updated",
        payload: {
          projectId: project.id,
          workspaceRoot: movePath,
          updatedAt,
          workspaceRepair: {
            expectedMissingWorkspaceRoot: command.expectedMissingWorkspaceRoot,
            workspaceRoot: command.workspaceRoot,
          },
        },
      });
      return events;
    }
    case "project.meta.update": {
      yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      if (command.workspaceRoot !== undefined) {
        yield* requireActiveProjectWorkspaceRootAbsent({
          readModel,
          command,
          workspaceRoot: command.workspaceRoot,
          exceptProjectId: command.projectId,
        });
      }
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "project.meta-updated",
        payload: {
          projectId: command.projectId,
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.workspaceRoot !== undefined ? { workspaceRoot: command.workspaceRoot } : {}),
          ...(command.defaultModelSelection !== undefined
            ? { defaultModelSelection: command.defaultModelSelection }
            : {}),
          ...(command.defaultThreadEnvMode !== undefined
            ? { defaultThreadEnvMode: command.defaultThreadEnvMode }
            : {}),
          ...(command.faviconPath !== undefined ? { faviconPath: command.faviconPath } : {}),
          ...(command.scripts !== undefined ? { scripts: command.scripts } : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "project.delete": {
      yield* requireProject({
        readModel,
        command,
        projectId: command.projectId,
      });
      const activeThreads = listThreadsByProjectId(readModel, command.projectId).filter(
        (thread) => thread.deletedAt === null,
      );
      if (activeThreads.length > 0 && command.force !== true) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: `Project '${command.projectId}' is not empty and cannot be deleted without force=true.`,
        });
      }
      if (activeThreads.length > 0) {
        return yield* decideCommandSequence({
          readModel,
          commands: [
            ...activeThreads.map(
              (thread): Extract<OrchestrationCommand, { type: "thread.delete" }> => ({
                type: "thread.delete",
                commandId: command.commandId,
                threadId: thread.id,
              }),
            ),
            {
              type: "project.delete",
              commandId: command.commandId,
              projectId: command.projectId,
            },
          ],
        });
      }

      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "project",
          aggregateId: command.projectId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "project.deleted" as const,
        payload: {
          projectId: command.projectId,
          deletedAt: occurredAt,
        },
      };
    }

    case "thread.create":
      return yield* createThreadEvent(command, readModel);
    case "thread.merge_back": {
      const target = yield* requireThread({ readModel, command, threadId: command.threadId });
      const source = yield* requireThread({ readModel, command, threadId: command.sourceThreadId });
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (
        source.deletedAt !== null ||
        target.archivedAt !== null ||
        target.deletedAt !== null ||
        source.projectId !== target.projectId
      )
        return yield* reject("Open the original parent thread before merging back.");
      if (workspaceIsBusy(target, control))
        return yield* reject(
          "Finish the parent thread's active work and clear its queue before merging back.",
        );
      const base = yield* withEventBase({
        aggregateKind: "thread",
        aggregateId: target.id,
        occurredAt: command.createdAt,
        commandId: command.commandId,
      });
      return {
        ...base,
        type: "thread.activity-appended" as const,
        payload: {
          threadId: target.id,
          mergeBack: { threadId: source.id, turnId: command.sourceTurnId },
          activity: {
            id: base.eventId,
            tone: "info" as const,
            kind: "context.merge-back",
            summary: "Fork context selected for the next message",
            payload: {},
            turnId: null,
            createdAt: command.createdAt,
          },
        },
      };
    }
    case "thread.side-chat.create":
    case "thread.fork": {
      const source = yield* requireThread({ readModel, command, threadId: command.sourceThreadId });
      if (command.type === "thread.side-chat.create") {
        if (source.sideChatOf || source.archivedAt !== null || source.deletedAt !== null)
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: "Start a side chat from an active parent thread.",
          });
      }
      const created = yield* createThreadEvent(
        {
          type: "thread.create",
          threadId: command.threadId,
          commandId: command.commandId,
          projectId: source.projectId,
          title: command.type === "thread.fork" ? source.title + " fork" : "Side chat",
          modelSelection: source.modelSelection,
          runtimeMode: source.runtimeMode,
          interactionMode: source.interactionMode,
          branch: source.branch,
          worktreePath: source.worktreePath,
          createdAt: command.createdAt,
        },
        readModel,
      );
      return {
        ...created,
        payload: {
          ...created.payload,
          ...(source.pullRequestDiscovery
            ? { pullRequestDiscovery: source.pullRequestDiscovery }
            : {}),
          ...(source.linkedPullRequest
            ? {
                linkedPullRequest: source.linkedPullRequest,
                additionalPullRequests: source.additionalPullRequests ?? null,
              }
            : {}),
          ...(command.type === "thread.fork"
            ? {
                forkedFrom: {
                  threadId: source.id,
                  turnId: command.sourceTurnId,
                  title: source.title,
                },
              }
            : {
                sideChatOf: {
                  threadId: source.id,
                  turnId: sideChatTurnId ?? null,
                  title: source.title,
                },
              }),
        },
      };
    }

    case "thread.side-chat.discard-unused":
    case "thread.delete": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (
        command.type === "thread.side-chat.discard-unused" &&
        (thread.sideChatOf?.threadId !== command.parentThreadId ||
          thread.archivedAt ||
          thread.deletedAt)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Only an open side chat of this parent can be discarded.",
        });
      }
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.deleted",
        payload: {
          threadId: command.threadId,
          deletedAt: occurredAt,
        },
      };
    }

    case "thread.archive": {
      yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.archived",
        payload: {
          threadId: command.threadId,
          archivedAt: occurredAt,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.unarchive": {
      yield* requireThreadArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unarchived",
        payload: {
          threadId: command.threadId,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.settle": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Server-side twin of the client's canSettle session check: a stale
      // or raced client must not settle a thread whose session is coming
      // alive or working.
      if (
        control?.hasActiveRun ||
        thread.session?.status === "starting" ||
        thread.session?.status === "running"
      ) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} has an active session and cannot be settled`,
          }),
        );
      }
      // Pending approval / user-input requests are blocked-on-you work: a
      // raced or stale client must not park them behind a settled override
      // that would surface only after the request resolves.
      if (control?.hasOpenRequest ?? hasOpenBlockingRequest(thread)) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} has a pending approval or user-input request and cannot be settled`,
          }),
        );
      }
      const occurredAt = yield* nowIso;
      // Settling inside the adoption window would hide just-requested work.
      if (threadHasQueuedTurnStart(thread, occurredAt, control)) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} has a queued turn start and cannot be settled`,
          }),
        );
      }
      // Settling an already-settled thread re-emits with the original
      // settledAt: the engine rejects zero-event commands, and bulk-settle /
      // double-click must stay silent no-ops rather than surface errors.
      const alreadySettled = thread.settledOverride === "settled" && thread.settledAt !== null;
      const settledEvent = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.settled" as const,
        payload: {
          threadId: command.threadId,
          settledAt: alreadySettled ? thread.settledAt : (autoSettlementAt ?? occurredAt),
          // A re-emission is a projected no-op: keep the existing updatedAt
          // so duplicate settles neither rewind nor churn ordering. A fresh
          // manual settle stamps command time. A sweep preserves activity ordering.
          updatedAt: alreadySettled || autoSettlementAt ? thread.updatedAt : occurredAt,
        },
      };
      // Settling is "I'm done with this": clear states that would keep the
      // row pinned or snoozed instead of showing the new settled state.
      const companionEvents: Array<Omit<OrchestrationEvent, "sequence">> = [];
      if (thread.pinnedAt != null) {
        companionEvents.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.unpinned" as const,
          payload: {
            threadId: command.threadId,
            updatedAt: occurredAt,
          },
        });
      }
      if (thread.snoozedUntil != null) {
        companionEvents.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.unsnoozed",
          payload: {
            threadId: command.threadId,
            reason: "user",
            updatedAt: occurredAt,
          },
        });
      }
      return companionEvents.length > 0 ? [settledEvent, ...companionEvents] : settledEvent;
    }

    case "thread.unsettle": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Idempotent by re-emission (see thread.settle): reducing the event a
      // second time lands on the same override state. A re-emission keeps
      // the existing updatedAt so duplicates do not churn ordering.
      const alreadyPinnedActive = thread.settledOverride === "active";
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unsettled",
        payload: {
          threadId: command.threadId,
          reason: command.reason,
          updatedAt: alreadyPinnedActive ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.snooze": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      // A wake time in the past would create a thread that is snoozed and
      // woken at once — the row would never leave the inbox but still carry
      // snooze state. Reject instead of silently normalizing. The negated
      // comparison also catches unparseable wake times (IsoDateTime is
      // structurally just a string): NaN fails every comparison, and an
      // unparseable snoozedUntil must never persist.
      if (!(Date.parse(command.snoozedUntil) > Date.parse(occurredAt))) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} snooze wake time ${command.snoozedUntil} is not in the future`,
          }),
        );
      }
      // Blocked-on-you work must not be snoozed away: a pending approval or
      // user-input request is the agent waiting on the user, and hiding it
      // defeats the request. (A running session IS snoozable — snooze only
      // affects visibility, never the agent.)
      if (control?.hasOpenRequest ?? hasOpenBlockingRequest(thread)) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} has a pending approval or user-input request and cannot be snoozed`,
          }),
        );
      }
      // A queued turn start — a user message no turn has adopted yet — is
      // invisible pending work: no session, no pending flags. Snoozing in
      // that window would hide a just-requested turn exactly the way settle
      // would.
      if (threadHasQueuedTurnStart(thread, occurredAt, control)) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} has a queued turn start and cannot be snoozed`,
          }),
        );
      }
      // Re-snoozing an already-snoozed thread to the SAME wake time is a
      // duplicate (double-click, raced clients): re-emit with the original
      // timestamps so the projection is a no-op. A different wake time is a
      // real change and stamps fresh.
      const existingSnoozedAt =
        thread.snoozedUntil === command.snoozedUntil && thread.snoozedAt != null
          ? thread.snoozedAt
          : null;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.snoozed",
        payload: {
          threadId: command.threadId,
          snoozedUntil: command.snoozedUntil,
          snoozedAt: existingSnoozedAt ?? occurredAt,
          updatedAt: existingSnoozedAt !== null ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.unsnooze": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Idempotent by re-emission (see thread.settle): waking a thread that
      // is not snoozed lands on the same null state without churning
      // updatedAt.
      const alreadyAwake = thread.snoozedUntil == null;
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unsnoozed",
        payload: {
          threadId: command.threadId,
          reason: command.reason,
          updatedAt: alreadyAwake ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.pin": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      // Re-pinning an already-pinned thread is a duplicate (double-click,
      // raced clients): re-emit with the original timestamps so the
      // projection is a no-op. Pinning has no lifecycle invariants — a pin
      // only ever promotes visibility, so it can never hide pending work.
      const existingPinnedAt = thread.pinnedAt ?? null;
      const pinnedEvent = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.pinned" as const,
        payload: {
          threadId: command.threadId,
          pinnedAt: existingPinnedAt ?? occurredAt,
          // A fresh pin takes the client's slot in the arranged order; on a
          // re-pin the existing key wins so raced duplicates cannot move a
          // thread the user already placed.
          ...(existingPinnedAt === null && command.orderKey !== undefined
            ? { pinOrderKey: command.orderKey }
            : {}),
          updatedAt: existingPinnedAt !== null ? thread.updatedAt : occurredAt,
        },
      };
      // Pinning is a promotion: it clears the parked states rather than
      // silently outranking them. An explicit settle un-settles (reason
      // "user", same override the un-settle button stamps), and a snooze's
      // return ticket is spent — the thread is on top NOW, not on Tuesday.
      const promotionEvents: Array<Omit<OrchestrationEvent, "sequence">> = [];
      if (thread.settledOverride === "settled") {
        promotionEvents.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.unsettled",
          payload: {
            threadId: command.threadId,
            reason: "user",
            updatedAt: occurredAt,
          },
        });
      }
      if (thread.snoozedUntil != null) {
        promotionEvents.push({
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt,
            commandId: command.commandId,
          })),
          type: "thread.unsnoozed",
          payload: {
            threadId: command.threadId,
            reason: "user",
            updatedAt: occurredAt,
          },
        });
      }
      return promotionEvents.length > 0 ? [pinnedEvent, ...promotionEvents] : pinnedEvent;
    }

    case "thread.unpin": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Idempotent by re-emission (see thread.settle): unpinning a thread
      // that is not pinned lands on the same null state without churning
      // updatedAt.
      const alreadyUnpinned = thread.pinnedAt == null;
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.unpinned",
        payload: {
          threadId: command.threadId,
          updatedAt: alreadyUnpinned ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.pin.reorder": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Only pinned threads have a slot in the arranged order. Rejecting
      // (rather than silently pinning) keeps a raced reorder-after-unpin
      // from resurrecting a pin the user just cleared.
      if (thread.pinnedAt == null) {
        return yield* Effect.fail(
          new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} is not pinned and cannot be reordered`,
          }),
        );
      }
      // Idempotent by re-emission (see thread.settle): a duplicate drop on
      // the same slot keeps the existing updatedAt so it projects as a no-op.
      const keyUnchanged = thread.pinOrderKey === command.orderKey;
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.pin-reordered",
        payload: {
          threadId: command.threadId,
          orderKey: command.orderKey,
          updatedAt: keyUnchanged ? thread.updatedAt : occurredAt,
        },
      };
    }

    case "thread.pull-request.snapshot": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const discovery = thread.pullRequestDiscovery;
      const original = threadPullRequests(thread);
      const apply = (link: (typeof original)[number], branch: boolean) => {
        const changed = command.updates.find(
          (update) =>
            update.branch === branch &&
            update.projectId === link.projectId &&
            update.expectedUrl === link.url &&
            update.expectedLinkedAt === (link.linkedAt ?? null) &&
            update.expectedSyncedAt === (link.snapshot?.syncedAt ?? null) &&
            update.snapshot.number === link.number &&
            matchesLinkedPullRequestUrl(link, update.snapshot.url),
        );
        if (!changed) return link;
        const { snapshot } = changed;
        if (
          link.snapshot &&
          (Date.parse(snapshot.updatedAt) < Date.parse(link.snapshot.updatedAt) ||
            (link.snapshot.state === "merged" && snapshot.state !== "merged"))
        )
          return link;
        return { ...link, url: snapshot.url, snapshot };
      };
      const links = original.map((link) => apply(link, false));
      const branch = discovery?.branchPullRequest;
      const nextBranch = branch ? apply(branch, true) : branch;
      const linksChanged = links.some((link, index) => link !== original[index]);
      if (thread.archivedAt || (!linksChanged && nextBranch === branch))
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The thread links changed during pull request refresh.",
        });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: thread.id,
          occurredAt: yield* nowIso,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: thread.id,
          updatedAt: thread.updatedAt,
          ...(linksChanged
            ? {
                linkedPullRequest: links[0]!,
                additionalPullRequests: links.length > 1 ? links.slice(1) : null,
              }
            : {}),
          ...(discovery && nextBranch && nextBranch !== branch
            ? { pullRequestDiscovery: { ...discovery, branchPullRequest: nextBranch } }
            : {}),
        },
      };
    }
    case "thread.pull-request.sync": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const project = readModel.projects.find((p) => p.id === thread.projectId);
      const previous = thread.pullRequestDiscovery;
      if (
        thread.archivedAt ||
        thread.projectId !== command.projectId ||
        !project ||
        project.deletedAt ||
        project.workspaceRoot !== command.workspaceRoot ||
        thread.worktreePath !== command.worktreePath ||
        thread.branch !== command.branch ||
        (previous?.branchPullRequest?.url ?? null) !== command.expectedUrl ||
        (command.branchPullRequest && command.branchPullRequest.projectId !== thread.projectId)
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The branch, project or checkout changed during pull request discovery.",
        });
      }
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: thread.id,
          occurredAt: yield* nowIso,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: thread.id,
          updatedAt: thread.updatedAt,
          pullRequestDiscovery: {
            branchPullRequest:
              previous?.branchPullRequest &&
              previous.branchPullRequest.url === command.branchPullRequest?.url
                ? previous.branchPullRequest
                : command.branchPullRequest,
            dismissed: previous?.dismissed ?? [],
          },
        },
      };
    }
    case "thread.meta.update": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (
        command.expectedWorktreePath !== undefined &&
        (thread.deletedAt !== null ||
          thread.worktreePath !== command.expectedWorktreePath ||
          (command.expectedBranch !== undefined && thread.branch !== command.expectedBranch))
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The worktree or branch changed before the update.",
        });
      if (
        thread.sideChatOf &&
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "A side chat cannot change folders.",
        });
      // Server updates that repeat the current folder, such as a branch rename,
      // stay valid during a turn. Agent handoffs use thread.workspace.move.
      // While a session is still opening, the turn start checks the folder again.
      // A failed session can keep its last turn id, but has no turn to stop.
      if (
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath &&
        thread.session?.status === "running"
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Stop the running turn or wait for it to finish before changing folders.",
        });
      const batch = command.pullRequestLinks;
      const legacy = command.linkedPullRequest;
      const occurredAt = yield* nowIso;
      const links = [...threadPullRequests(thread)];
      let dismissed = [...(thread.pullRequestDiscovery?.dismissed ?? [])];
      const discovered = thread.pullRequestDiscovery?.branchPullRequest ?? null;

      if (batch && legacy !== undefined)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Supply only one pull request update.",
        });
      const remove = batch ? batch.action === "unlink" : legacy === null;
      // Preserve the branch PR when a user starts a collection on this thread.
      if (
        batch &&
        !remove &&
        !agentPullRequest &&
        !links.length &&
        discovered &&
        visibleThreadPullRequest(thread) &&
        !batch.targets.some((target) => matchesLinkedPullRequestUrl(discovered, target.url))
      ) {
        links.push({ ...discovered, linkedAt: occurredAt });
      }

      const targets =
        batch?.targets ?? (legacy === null ? links.slice(0, 1) : legacy ? [legacy] : []);
      for (const target of targets) {
        const index = links.findIndex(
          (link) =>
            link.number === target.number &&
            (link.url === target.url || matchesLinkedPullRequestUrl(link, target.url)),
        );
        const previous = links[index];
        if (
          agentPullRequest &&
          (target.projectId !== thread.projectId ||
            (remove && previous?.source !== "agent") ||
            (!batch && !remove && links.length && index !== 0))
        )
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail:
              "An agent cannot replace or remove a user link or change another project's links.",
          });
        if (remove) {
          if (previous) links.splice(index, 1);
          const hidden =
            previous ??
            (discovered && matchesLinkedPullRequestUrl(discovered, target.url) ? discovered : null);
          if (hidden && !dismissed.some((url) => matchesLinkedPullRequestUrl(hidden, url)))
            dismissed.push(hidden.url);
          continue;
        }
        if (previous && agentPullRequest) continue;
        dismissed = dismissed.filter(
          (url) => url !== target.url && !matchesLinkedPullRequestUrl(target, url),
        );
        const link = {
          projectId: target.projectId,
          repository: target.repository,
          number: target.number,
          url: target.url,
          linkedAt: previous?.linkedAt ?? occurredAt,
          ...(previous?.snapshot && previous.projectId === target.projectId
            ? { snapshot: previous.snapshot }
            : {}),
          ...(agentPullRequest ? { source: "agent" as const } : {}),
        };
        if (previous) links[index] = link;
        else if (batch) links.push(link);
        else links.unshift(link);
      }
      if (links.length > 25)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "A thread can track up to 25 pull requests.",
        });
      const branch =
        command.branch !== undefined &&
        command.expectedBranch !== undefined &&
        thread.branch !== command.expectedBranch
          ? thread.branch
          : command.branch;
      const moved =
        (branch !== undefined && branch !== thread.branch) ||
        (command.worktreePath !== undefined && command.worktreePath !== thread.worktreePath);
      // Merge against the latest committed switches, including changes from other clients.
      let toolOverrides;
      if (command.setMcpServer) {
        const { name, enabled } = command.setMcpServer;
        const mcpServers = { ...thread.toolOverrides?.mcpServers };
        if (enabled === null) delete mcpServers[name];
        else mcpServers[name] = enabled;
        toolOverrides = { ...thread.toolOverrides, mcpServers };
      }
      if (command.setSkill) {
        toolOverrides = {
          ...(toolOverrides ?? thread.toolOverrides),
          skills: updateSkillSwitch(thread.toolOverrides?.skills, command.setSkill),
        };
      }
      const discoveryChanged =
        (moved && discovered) ||
        dismissed.length !== (thread.pullRequestDiscovery?.dismissed.length ?? 0);
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(toolOverrides ? { toolOverrides } : {}),
          ...(command.title !== undefined ? { title: command.title } : {}),
          ...(command.regenerateTitle === true
            ? {
                regenerateTitle: true as const,
                previousTitle: thread.title,
                titleRegeneration: {
                  requestId: command.commandId,
                  startedAt: occurredAt,
                },
              }
            : {}),
          ...(command.title !== undefined && thread.titleRegeneration != null
            ? { titleRegeneration: null }
            : {}),
          ...(command.modelSelection !== undefined
            ? { modelSelection: command.modelSelection }
            : {}),
          ...(branch !== undefined ? { branch } : {}),
          ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
          ...(discoveryChanged
            ? { pullRequestDiscovery: { branchPullRequest: moved ? null : discovered, dismissed } }
            : {}),
          ...(batch || legacy !== undefined
            ? {
                linkedPullRequest: links[0] ?? null,
                additionalPullRequests: links.length > 1 ? links.slice(1) : null,
              }
            : {}),
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.title.regeneration.complete": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const requestIsCurrent = thread.titleRegeneration?.requestId === command.requestId;
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(requestIsCurrent && command.title !== undefined ? { title: command.title } : {}),
          ...(requestIsCurrent ? { titleRegeneration: null } : {}),
          updatedAt: requestIsCurrent ? occurredAt : thread.updatedAt,
        },
      };
    }

    case "thread.runtime-mode.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.runtime-mode-set",
        payload: {
          threadId: command.threadId,
          runtimeMode: command.runtimeMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "thread.interaction-mode.set": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const occurredAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt,
          commandId: command.commandId,
        })),
        type: "thread.interaction-mode-set",
        payload: {
          threadId: command.threadId,
          interactionMode: command.interactionMode,
          updatedAt: occurredAt,
        },
      };
    }

    case "message.dispatch": {
      const launch = command.dispatchMode;
      if (launch.type !== "defer_start")
        return yield* dispatchMessage(
          command,
          readModel,
          undefined,
          control?.hasMaintenanceTurn,
          parkSteer,
        );
      const { createThread, workspaceStrategy } = launch;
      const project = yield* requireProject({
        command,
        readModel,
        projectId: createThread.projectId,
      });
      const invalidRef = (ref: string) => ref.startsWith("-") || /[\p{Cc}\s]/u.test(ref);
      if (
        project.deletedAt !== null ||
        (workspaceStrategy.type !== "worktree" && launch.runSetupScript) ||
        (workspaceStrategy.type !== "root" && invalidRef(workspaceStrategy.branch)) ||
        (workspaceStrategy.type === "worktree" &&
          (!launchPath || invalidRef(workspaceStrategy.baseRef))) ||
        (workspaceStrategy.type === "existing_worktree" &&
          (launchPath !== workspaceStrategy.worktreePath ||
            workspaceStrategy.worktreePath === project.workspaceRoot))
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Invalid project or workspace strategy for a thread launch.",
        });
      }
      const created = yield* createThreadEvent(
        {
          ...createThread,
          type: "thread.create",
          threadId: command.threadId,
          commandId: command.commandId,
          branch: workspaceStrategy.branch ?? null,
          worktreePath: launchPath ?? null,
        },
        readModel,
      );
      const next = yield* projectEvent(readModel, {
        ...created,
        sequence: readModel.snapshotSequence + 1,
      }).pipe(Effect.orDie);
      const messages = yield* dispatchMessage(command, next, {
        projectId: project.id,
        projectRoot: project.workspaceRoot,
        workspaceStrategy,
        runSetupScript: launch.runSetupScript,
      });
      return [created, ...messages];
    }
    case "thread.turn.start":
      return yield* dispatchMessage(command, readModel);

    case "run.resume": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      if (
        !preparationRequest ||
        thread.deletedAt ||
        thread.session?.activeTurnId ||
        thread.session?.status === "running" ||
        thread.session?.status === "starting"
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "This thread can no longer resume that request.",
        });
      const createdAt = yield* nowIso;
      const { messageId, modelSelection, sourceProposedPlan, freshContext, creationSource } =
        preparationRequest;
      return [
        ...(yield* threadActivityEvents(command, thread, createdAt)),
        {
          ...(yield* withEventBase({
            aggregateKind: "thread",
            aggregateId: command.threadId,
            occurredAt: createdAt,
            commandId: command.commandId,
          })),
          type: "thread.turn-start-requested",
          payload: {
            threadId: command.threadId,
            messageId,
            createdAt,
            manualContinuationOfRunId: command.runId,
            ...(preparationRequest.worktreeHandoffTurnId
              ? { worktreeHandoffTurnId: preparationRequest.worktreeHandoffTurnId }
              : {}),
            ...(modelSelection ? { modelSelection } : {}),
            ...(sourceProposedPlan && !command.native ? { sourceProposedPlan } : {}),
            ...(command.native
              ? { nativeContinuation: true as const }
              : freshContext
                ? { freshContext }
                : {}),
            ...(creationSource ? { creationSource } : {}),
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
          },
        },
      ];
    }

    case "prepared-run.retry":
    case "thread.queued-turn.release": {
      yield* requireThreadNotArchived({ readModel, command, threadId: command.threadId });
      const original = command.type === "prepared-run.retry" ? preparationRequest : command.request;
      if (!original)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "No failed workspace preparation is available to retry.",
        });
      const {
        queueAfterActive: _,
        queuedFrom: _queuedFrom,
        steerWhenReadyRunId: _steerWhenReadyRunId,
        ...request
      } = original;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: yield* nowIso,
          commandId: command.commandId,
        })),
        type: "thread.turn-start-requested",
        payload: {
          ...request,
          threadId: command.threadId,
          releasedRunId: command.runId,
          ...(command.type === "prepared-run.retry" ? { preparationRetry: true as const } : {}),
        },
      };
    }
    case "thread.workspace.move": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const project = yield* requireProject({ readModel, command, projectId: command.projectId });
      const reject = (detail: string) =>
        new OrchestrationCommandInvariantError({ commandType: command.type, detail });
      if (thread.sideChatOf)
        return yield* reject("Fork a side chat before moving it to another workspace.");
      if (thread.deletedAt !== null || project.deletedAt !== null)
        return yield* reject("The thread or destination project is unavailable.");
      if (
        thread.projectId !== command.expectedProjectId ||
        thread.worktreePath !== command.expectedWorktreePath
      )
        return yield* reject("The thread's workspace changed. Refresh and try again.");
      if (handoff) {
        // Only the server can supply this option. The move, session retirement
        // and optional new run are projected in one event-store transaction.
        const session = thread.session;
        if (
          !movePath ||
          !session ||
          thread.modelSelection.instanceId !== handoff.instanceId ||
          !handoff.isCurrent(thread) ||
          session.providerInstanceId !== handoff.instanceId ||
          (session.activeTurnId !== null && session.activeTurnId !== handoff.turnId) ||
          session.status === "starting" ||
          control?.hasMaintenanceTurn ||
          control?.hasWaitingRun ||
          control?.hasQueuedRun ||
          control?.hasOpenRequest ||
          thread.providerSwitchTarget
        )
          return yield* reject(
            "Finish other work and pending requests before handing off this thread.",
          );
        const createdAt = yield* nowIso;
        const commands: OrchestrationCommand[] = [];
        if (session.activeTurnId !== null)
          commands.push({
            type: "thread.session.set",
            commandId: command.commandId,
            threadId: thread.id,
            createdAt,
            // A committed handoff completes the caller's work in this checkout.
            // Keep a user stop visible as an interruption.
            session: {
              ...session,
              status: handoff.resume ? "ready" : "stopped",
              activeTurnId: null,
              updatedAt: createdAt,
            },
          });
        commands.push({ ...command, worktreePath: movePath });
        if (handoff.resume)
          commands.push({
            type: "thread.turn.start",
            commandId: command.commandId,
            threadId: thread.id,
            message: {
              messageId: handoff.messageId,
              role: "user",
              attachments: [],
              text: worktreeResumeNotice,
            },
            modelSelection: handoff.resume,
            interactionMode: thread.interactionMode,
            runtimeMode: thread.runtimeMode,
            createdAt,
          });
        const planned = yield* decideCommandSequence({ commands, readModel });
        return planned.map((event) =>
          event.type === "thread.meta-updated"
            ? { ...event, payload: { ...event.payload, branch: handoff.branch } }
            : event.type === "thread.message-sent"
              ? { ...event, payload: { ...event.payload, role: "system" as const } }
              : event.type === "thread.turn-start-requested"
                ? { ...event, payload: { ...event.payload, worktreeHandoffTurnId: handoff.turnId } }
                : event,
        );
      }
      if (workspaceIsBusy(thread, control))
        return yield* reject(
          "Finish active work, queued runs and pending requests before changing workspace.",
        );
      return yield* workspaceChange(command, thread, yield* nowIso, movePath);
    }
    case "thread.model-selection.set":
    case "provider.switch": {
      const thread = yield* requireThreadNotArchived({
        readModel,
        command,
        threadId: command.threadId,
      });
      const updatedAt = yield* nowIso;
      if (
        command.type === "thread.model-selection.set" &&
        command.modelSelection.instanceId !== thread.modelSelection.instanceId
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Use provider.switch to change the selected provider instance.",
        });
      }
      if (
        command.type === "provider.switch" &&
        (thread.session?.status === "starting" ||
          thread.session?.status === "running" ||
          thread.session?.activeTurnId != null ||
          hasOpenBlockingRequest(thread))
      ) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "Finish active work and pending requests before switching providers.",
        });
      }
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: updatedAt,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          modelSelection: command.modelSelection,
          ...(command.type === "provider.switch" ? { providerSwitch: true as const } : {}),
          updatedAt,
        },
      };
    }
    case "queued-message.promote-to-steer": {
      yield* requireThreadNotArchived({ readModel, command, threadId: command.threadId });
      if (!promotion)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "This message cannot steer the selected turn. Check the queue and current model.",
        });
      const updatedAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: updatedAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: { ...promotion, updatedAt },
      };
    }
    case "queued-run.edit": {
      yield* requireThreadNotArchived({ readModel, command, threadId: command.threadId });
      if (!waitingMessage || (!command.text.trim() && !command.attachments?.length)) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "A waiting message with text or an attachment is required.",
        });
      }
      const updatedAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: updatedAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          ...waitingMessage,
          threadId: command.threadId,
          editedQueuedRunId: command.runId,
          ...(command.attachments !== undefined ? { attachments: command.attachments } : {}),
          ...(command.attachmentClaims
            ? { editedQueuedAttachmentsHash: command.attachmentClaims.sourceHash }
            : {}),
          ...(command.modelSelection ? { editedQueuedModelSelection: command.modelSelection } : {}),
          queueAfterActive: true,
          role: "user",
          text: command.text,
          turnId: null,
          streaming: false,
          updatedAt,
        },
      };
    }
    case "queue.resume":
    case "queued-run.start":
    case "queued-run.reorder": {
      yield* requireThreadNotArchived({ readModel, command, threadId: command.threadId });
      const updatedAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: updatedAt,
          commandId: command.commandId,
        })),
        type: "thread.meta-updated",
        payload: {
          threadId: command.threadId,
          ...(command.type === "queued-run.reorder"
            ? { queueMove: { runId: command.runId, beforeRunId: command.beforeRunId } }
            : {
                queueRelease: command.type === "queued-run.start" ? { runId: command.runId } : {},
              }),
          updatedAt,
        },
      };
    }
    case "queued-run.cancel": {
      yield* requireThreadNotArchived({ readModel, command, threadId: command.threadId });
      const createdAt = yield* nowIso;
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: createdAt,
          commandId: command.commandId,
        })),
        type: "thread.turn-interrupt-requested",
        payload: { threadId: command.threadId, runId: command.runId, createdAt },
      };
    }
    case "run.interrupt":
    case "thread.turn.interrupt": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      const createdAt = command.type === "run.interrupt" ? yield* nowIso : command.createdAt;
      const turnId =
        command.type === "run.interrupt"
          ? (thread.session?.activeTurnId ?? undefined)
          : command.turnId;
      if (
        command.type === "thread.turn.interrupt" &&
        turnId !== undefined &&
        thread.session?.activeTurnId !== turnId
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The requested turn is no longer the active turn.",
        });
      // A preparing run has no provider turn. EventSink verifies the run ID
      // and cancels the pending effect in the event transaction.
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: createdAt,
          commandId: command.commandId,
        })),
        type: "thread.turn-interrupt-requested",
        payload: {
          threadId: command.threadId,
          ...(turnId !== undefined ? { turnId } : {}),
          ...(command.holdQueue ? { holdQueue: true } : {}),
          ...(command.type === "run.interrupt"
            ? {
                runId: command.runId,
                ...(command.reason !== undefined ? { reason: command.reason } : {}),
              }
            : {}),
          createdAt,
        },
      };
    }

    case "thread.approval.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        })),
        type: "thread.approval-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          decision: command.decision,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.user-input.respond": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {
            requestId: command.requestId,
          },
        })),
        type: "thread.user-input-response-requested",
        payload: {
          threadId: command.threadId,
          requestId: command.requestId,
          answers: command.answers,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.checkpoint.revert": {
      const thread = yield* requireThread({ readModel, command, threadId: command.threadId });
      if (thread.sideChatOf)
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "A side chat cannot restore its parent's workspace.",
        });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.checkpoint-revert-requested",
        payload: {
          threadId: command.threadId,
          turnCount: command.turnCount,
          createdAt: command.createdAt,
        },
      };
    }

    case "thread.session.stop": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      // Settle-cleanup stops are conditional: between the settle landing and
      // this command, another client may have re-engaged the thread (a turn
      // start unsettles it and brings the session alive). Commands are
      // decided serially against this read model, so checking here — not in
      // the dispatcher's pre-settle snapshot — closes that race.
      if (command.onlyIfArchived && !thread.archivedAt) {
        return yield* new OrchestrationCommandInvariantError({
          commandType: command.type,
          detail: "The thread is no longer archived.",
        });
      }
      if (command.onlyIfSettled === true) {
        const sessionComingAlive =
          thread.session?.status === "starting" || thread.session?.status === "running";
        if (
          thread.settledOverride !== "settled" ||
          sessionComingAlive ||
          threadHasQueuedTurnStart(thread, command.createdAt)
        ) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail: `thread ${command.threadId} was re-engaged after settle; skipping session stop`,
          });
        }
      }
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.session-stop-requested",
        payload: {
          ...(command.onlyIfArchived && thread.archivedAt ? { archivedAt: thread.archivedAt } : {}),
          threadId: command.threadId,
          createdAt: command.createdAt,
        },
      };
    }

    case "prepared-run.fail":
    case "thread.session.set": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const sessionSetEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          metadata: {},
        })),
        type: "thread.session-set",
        payload: {
          threadId: command.threadId,
          session: command.session,
          ...(command.type === "thread.session.set" && command.unsentWorkspaceRun
            ? { resumableRunId: command.unsentWorkspaceRun.runId }
            : {}),
          ...(command.type === "prepared-run.fail"
            ? { failedPreparationRunId: command.runId }
            : {}),
          ...(command.type === "thread.session.set" && command.backgroundWake
            ? { backgroundWake: command.backgroundWake }
            : {}),
        },
      };
      // Only a session coming alive is activity worth waking a settled thread
      // for — status writes like ready/stopped/error arrive after the fact and
      // must not fight a user's explicit settle. Snooze is deliberately NOT
      // cleared here: snooze never pauses the agent, so its session starting
      // or erroring is not the user re-engaging. Blocked/failed work still
      // surfaces immediately — effectiveSnoozed refuses to classify a thread
      // with a raised hand (approval / input / failure / fresh completion)
      // as snoozed, without spending the return ticket.
      const isSessionActivity =
        command.session.status === "starting" || command.session.status === "running";
      // Real activity resets ANY override (settled wakes, active unpins).
      if (thread.settledOverride === null || !isSessionActivity) {
        return sessionSetEvent;
      }
      const unsettledEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.unsettled",
        payload: {
          threadId: command.threadId,
          reason: "activity",
          updatedAt: command.createdAt,
        },
      };
      return [unsettledEvent, sessionSetEvent];
    }

    case "thread.message.assistant.delta": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          text: command.delta,
          turnId: command.turnId ?? null,
          streaming: true,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.message.assistant.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId: command.messageId,
          role: "assistant",
          ...(command.withdrawn ? { withdrawn: true as const } : {}),
          text: command.withdrawn ? "" : (command.correctedText ?? ""),
          turnId: command.turnId ?? null,
          streaming: false,
          createdAt: command.createdAt,
          updatedAt: command.createdAt,
        },
      };
    }

    case "thread.proposed-plan.upsert": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.proposed-plan-upserted",
        payload: {
          threadId: command.threadId,
          proposedPlan: command.proposedPlan,
        },
      };
    }

    case "thread.turn.diff.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.turn-diff-completed",
        payload: {
          threadId: command.threadId,
          turnId: command.turnId,
          checkpointTurnCount: command.checkpointTurnCount,
          checkpointRef: command.checkpointRef,
          status: command.status,
          files: command.files,
          ...(command.checkpointWorkspace
            ? { checkpointWorkspace: command.checkpointWorkspace }
            : {}),
          assistantMessageId: command.assistantMessageId ?? null,
          completedAt: command.completedAt,
        },
      };
    }

    case "thread.revert.complete": {
      yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      return {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.reverted",
        payload: {
          threadId: command.threadId,
          turnCount: command.turnCount,
        },
      };
    }

    case "thread.activity.append": {
      const thread = yield* requireThread({
        readModel,
        command,
        threadId: command.threadId,
      });
      const requestId =
        typeof command.activity.payload === "object" &&
        command.activity.payload !== null &&
        "requestId" in command.activity.payload &&
        typeof (command.activity.payload as { requestId?: unknown }).requestId === "string"
          ? ((command.activity.payload as { requestId: string })
              .requestId as OrchestrationEvent["metadata"]["requestId"])
          : undefined;
      const activityAppendedEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
          ...(requestId !== undefined ? { metadata: { requestId } } : {}),
        })),
        type: "thread.activity-appended",
        payload: {
          threadId: command.threadId,
          activity: command.activity,
        },
      };
      // An approval or user-input request is blocked-on-you work — it must
      // never stay hidden inside a settled slim row.
      const wakesSettledThread =
        command.activity.kind === "approval.requested" ||
        command.activity.kind === "user-input.requested";
      // Real activity resets ANY override (settled wakes, active unpins).
      if (thread.settledOverride === null || !wakesSettledThread) {
        return activityAppendedEvent;
      }
      const unsettledEvent: Omit<OrchestrationEvent, "sequence"> = {
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: command.createdAt,
          commandId: command.commandId,
        })),
        type: "thread.unsettled",
        payload: {
          threadId: command.threadId,
          reason: "activity",
          updatedAt: command.createdAt,
        },
      };
      return [unsettledEvent, activityAppendedEvent];
    }

    default: {
      command satisfies never;
      const fallback = command as never as { type: string };
      return yield* new OrchestrationCommandInvariantError({
        commandType: fallback.type,
        detail: `Unknown command type: ${fallback.type}`,
      });
    }
  }
});
