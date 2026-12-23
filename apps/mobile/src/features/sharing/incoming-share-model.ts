import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@notcodex/client-runtime/state/attachments";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import type { ResolvedSharePayload, SharePayload } from "expo-sharing";

import { DraftComposerAttachmentSchema } from "../../lib/composer-image-schema";
import { estimateBase64ByteSize } from "../../lib/base64";
import { normalizeComposerImageMimeType } from "../../lib/composerImageMime";
import type { DraftComposerAttachment } from "../../lib/composerImages";

export interface IncomingShareDraft {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly createdAt: string;
  /** Stable only while the native handoff still needs acknowledgement. */
  readonly nativeReplayKey?: string;
  readonly destination?: IncomingShareDestination;
  readonly text: string;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly warnings: ReadonlyArray<string>;
}

export interface IncomingShareDestination {
  readonly environmentId: string;
  readonly projectId: string;
}

const IncomingShareDestinationSchema = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
});

export const IncomingShareDraftSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  id: Schema.String,
  createdAt: Schema.String,
  nativeReplayKey: Schema.optional(Schema.String),
  destination: Schema.optional(IncomingShareDestinationSchema),
  text: Schema.String,
  attachments: Schema.Array(DraftComposerAttachmentSchema),
  warnings: Schema.Array(Schema.String),
});

const decodeIncomingShareDraftSync = Schema.decodeUnknownSync(IncomingShareDraftSchema);

// Native shares are serialized through JSON and then persisted again by the
// composer. Bounding each image is not enough: several valid 10 MB images can
// otherwise briefly require hundreds of megabytes as base64 strings and JSON
// copies. Keep the aggregate budget aligned with the provider's single-image
// limit while still allowing several ordinary screenshots in one handoff.
export const INCOMING_SHARE_MAX_TOTAL_IMAGE_BYTES = PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;

export function decodeIncomingShareDraft(value: unknown): IncomingShareDraft {
  return decodeIncomingShareDraftSync(value);
}

/**
 * `file:` path with the iOS `/private` prefix stripped, so URIs that reach the
 * same file through the `/var` symlink and through `/private/var` compare
 * equal. Null for anything that is not a `file:` URI.
 */
function normalizedFileUriPath(uri: string): string | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") {
      return null;
    }
    const path = decodeURIComponent(url.pathname);
    // URL parsing collapses literal ".." segments, but an encoded separator
    // survives it: "..%2F.." decodes to "../..", which the filesystem would
    // resolve outside the root the lexical containment check accepted.
    if (path.split("/").includes("..")) {
      return null;
    }
    return path.startsWith("/private/var/") ? path.slice("/private".length) : path;
  } catch {
    return null;
  }
}

/**
 * Whether a shared `file:` URI points strictly inside one of the directories
 * this app owns (its sandbox and its share-extension App Group container).
 * Share cleanup must never delete anything else: an iOS open-in-place share
 * hands over the sender's own file URL, and deleting it destroys the user's
 * document.
 */
export function isShareFileUriUnderOwnedRoots(
  uri: string,
  ownedRootUris: ReadonlyArray<string>,
): boolean {
  const path = normalizedFileUriPath(uri);
  if (path === null) {
    return false;
  }
  return ownedRootUris.some((rootUri) => {
    const rootPath = normalizedFileUriPath(rootUri);
    if (rootPath === null) {
      return false;
    }
    const root = rootPath.endsWith("/") ? rootPath : `${rootPath}/`;
    return path.startsWith(root) && path.length > root.length;
  });
}

export interface IncomingShareFileReader {
  readonly readBase64: (uri: string) => Promise<string>;
  readonly removeOwnedFile: (uri: string) => Promise<void> | void;
  readonly persistFile?: (uri: string, name: string) => Promise<string>;
  readonly readSize?: (uri: string) => Promise<number | null>;
}

/** Apply the destination server's file support after the user chooses a project. */
export function selectIncomingShareAttachments(input: {
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly maxFileAttachmentBytes: number | null;
}): {
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly warnings: ReadonlyArray<string>;
} {
  const attachments: DraftComposerAttachment[] = [];
  const warnings: string[] = [];

  for (const attachment of input.attachments) {
    if (attachment.type === "image") {
      attachments.push(attachment);
      continue;
    }
    if (input.maxFileAttachmentBytes === null) {
      warnings.push(`'${attachment.name}' was skipped because this server does not support files.`);
      continue;
    }
    const maxFileAttachmentBytes = clampFileAttachmentUploadBytes(input.maxFileAttachmentBytes);
    if (attachment.sizeBytes > maxFileAttachmentBytes) {
      warnings.push(fileAttachmentTooLargeMessage(attachment.name, maxFileAttachmentBytes));
      continue;
    }
    attachments.push(attachment);
  }

  return { attachments, warnings };
}

export function selectIncomingShareAttachmentsForServer(input: {
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly serverConfig: {
    readonly environment: {
      readonly capabilities: {
        readonly attachmentUploads?: boolean;
        readonly fileAttachments?: { readonly maxUploadBytes: number };
      };
    };
  } | null;
}):
  | { readonly status: "pending" }
  | {
      readonly status: "ready";
      readonly attachments: ReadonlyArray<DraftComposerAttachment>;
      readonly warnings: ReadonlyArray<string>;
    } {
  const hasFiles = input.attachments.some((attachment) => attachment.type === "file");
  if (hasFiles && input.serverConfig === null) {
    return { status: "pending" };
  }
  const capabilities = input.serverConfig?.environment.capabilities;
  const maxFileAttachmentBytes =
    capabilities?.attachmentUploads === true
      ? (capabilities.fileAttachments?.maxUploadBytes ?? null)
      : null;
  return {
    status: "ready",
    ...selectIncomingShareAttachments({
      attachments: input.attachments,
      maxFileAttachmentBytes,
    }),
  };
}

function sharedText(payloads: ReadonlyArray<SharePayload>): string {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const payload of payloads) {
    if (payload.shareType !== "text" && payload.shareType !== "url") {
      continue;
    }
    const value = payload.value.trim();
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    values.push(value);
  }
  return values.join("\n\n");
}

function resolvedImageFor(
  payload: SharePayload,
  index: number,
  resolvedPayloads: ReadonlyArray<ResolvedSharePayload>,
  consumedIndexes: Set<number>,
): ResolvedSharePayload | undefined {
  const sameIndex = resolvedPayloads[index];
  if (
    !consumedIndexes.has(index) &&
    sameIndex?.shareType === payload.shareType &&
    sameIndex.value === payload.value
  ) {
    consumedIndexes.add(index);
    return sameIndex;
  }
  const matchingIndex = resolvedPayloads.findIndex(
    (candidate, candidateIndex) =>
      !consumedIndexes.has(candidateIndex) &&
      candidate.shareType === payload.shareType &&
      candidate.value === payload.value,
  );
  if (matchingIndex < 0) {
    return undefined;
  }
  consumedIndexes.add(matchingIndex);
  return resolvedPayloads[matchingIndex];
}

async function releaseOwnedFiles(
  fileReader: IncomingShareFileReader,
  uris: ReadonlyArray<string | undefined>,
): Promise<void> {
  for (const uri of new Set(uris.filter((candidate): candidate is string => Boolean(candidate)))) {
    try {
      await fileReader.removeOwnedFile(uri);
    } catch {
      // Temporary-file cleanup is best-effort and must never discard content
      // that was successfully converted into a durable composer attachment.
    }
  }
}

function fallbackName(uri: string, index: number, mimeType: string): string {
  try {
    const pathName = new URL(uri).pathname.split("/").findLast((segment) => segment.length > 0);
    if (pathName) {
      return decodeURIComponent(pathName);
    }
  } catch {
    // Fall through to a deterministic attachment name.
  }
  const extension = mimeType.split("/")[1]?.replace(/[^a-z0-9.+-]/gi, "") || "png";
  return `shared-image-${index + 1}.${extension}`;
}

export async function buildIncomingShareDraft(input: {
  readonly payloads: ReadonlyArray<SharePayload>;
  readonly resolvedPayloads: ReadonlyArray<ResolvedSharePayload>;
  readonly fileReader: IncomingShareFileReader;
  readonly id: string;
  readonly createdAt: string;
}): Promise<IncomingShareDraft> {
  const attachments: DraftComposerAttachment[] = [];
  const warnings: string[] = [];
  const consumedResolvedPayloadIndexes = new Set<number>();
  const ownedUrisToRelease = new Set<string>();
  let warnedAttachmentLimit = false;
  let warnedTotalImageLimit = false;
  let totalImageBytes = 0;

  const markOwnedUrisForRelease = (...uris: ReadonlyArray<string | undefined>) => {
    for (const uri of uris) {
      if (uri) {
        ownedUrisToRelease.add(uri);
      }
    }
  };

  for (const [index, payload] of input.payloads.entries()) {
    if (payload.shareType === "text" || payload.shareType === "url") {
      continue;
    }
    const resolved = resolvedImageFor(
      payload,
      index,
      input.resolvedPayloads,
      consumedResolvedPayloadIndexes,
    );
    const uri = resolved?.contentUri ?? payload.value;
    if (attachments.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      if (!warnedAttachmentLimit) {
        warnings.push(
          `Only the first ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} shared ${payload.shareType === "image" ? "images" : "files"} were attached.`,
        );
        warnedAttachmentLimit = true;
      }
      markOwnedUrisForRelease(uri, payload.value);
      continue;
    }

    if (payload.shareType !== "image") {
      const mimeType =
        (resolved?.contentMimeType ?? payload.mimeType)?.trim().toLowerCase() ||
        "application/octet-stream";
      // Newer Android senders may include the display name on the raw payload.
      const sharedFileName =
        "originalName" in payload &&
        typeof payload.originalName === "string" &&
        payload.originalName.trim().length > 0
          ? payload.originalName
          : undefined;
      const name = resolved?.originalName ?? sharedFileName ?? fallbackName(uri, index, mimeType);
      if (!uri) {
        warnings.push("One shared file could not be read.");
        continue;
      }
      let persistedFileUri: string | undefined;
      let retainedFileUri: string | undefined;
      try {
        let sizeBytes = resolved?.contentSize ?? (await input.fileReader.readSize?.(uri)) ?? null;
        if (
          (sizeBytes === null || (sizeBytes === 0 && uri.startsWith("content:"))) &&
          input.fileReader.persistFile
        ) {
          persistedFileUri = await input.fileReader.persistFile(uri, name);
          sizeBytes = (await input.fileReader.readSize?.(persistedFileUri)) ?? null;
        }
        if (sizeBytes === null) {
          warnings.push(`The size of '${name}' could not be determined.`);
          if (persistedFileUri) {
            await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
          }
          continue;
        }
        if (sizeBytes <= 0) {
          warnings.push(`'${name}' is empty or could not be read.`);
          if (persistedFileUri) {
            await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
          }
          continue;
        }
        if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          warnings.push(fileAttachmentTooLargeMessage(name, PROVIDER_SEND_TURN_MAX_FILE_BYTES));
          if (persistedFileUri) {
            await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
          }
          continue;
        }
        if (persistedFileUri === undefined && input.fileReader.persistFile) {
          persistedFileUri = await input.fileReader.persistFile(uri, name);
          // An Android content: source can misreport its size while the
          // stored copy is what uploads, so the copy's measured size is what
          // the attachment must record. A measured zero means the copy holds
          // no bytes: reject it, whatever the source claimed.
          const storedSize = (await input.fileReader.readSize?.(persistedFileUri)) ?? null;
          if (storedSize !== null) {
            sizeBytes = storedSize;
          }
          if (sizeBytes <= 0) {
            warnings.push(`'${name}' is empty or could not be read.`);
            await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
            continue;
          }
          if (sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
            warnings.push(fileAttachmentTooLargeMessage(name, PROVIDER_SEND_TURN_MAX_FILE_BYTES));
            await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
            continue;
          }
        }
        attachments.push({
          id: `${input.id}:file:${index}`,
          type: "file",
          name,
          mimeType,
          sizeBytes,
          fileUri: persistedFileUri ?? uri,
        });
        retainedFileUri = persistedFileUri ?? uri;
      } catch (error) {
        warnings.push(error instanceof Error ? error.message : `Could not read '${name}'.`);
        // A copy persisted before the failure has no attachment referencing
        // it; release it or it leaks in the app's attachment directory.
        if (persistedFileUri !== undefined) {
          await releaseOwnedFiles(input.fileReader, [persistedFileUri]);
        }
      } finally {
        markOwnedUrisForRelease(
          ...[uri, payload.value].filter((candidate) => candidate !== retainedFileUri),
        );
      }
      continue;
    }
    const mimeType = normalizeComposerImageMimeType(resolved?.contentMimeType ?? payload.mimeType);
    if (!uri || !mimeType) {
      warnings.push("One shared item was not a supported image.");
      markOwnedUrisForRelease(uri, payload.value);
      continue;
    }
    if (
      resolved?.contentSize !== null &&
      resolved?.contentSize !== undefined &&
      resolved.contentSize > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
    ) {
      warnings.push(
        `'${resolved.originalName ?? fallbackName(uri, index, mimeType)}' exceeds the 10 MB attachment limit.`,
      );
      markOwnedUrisForRelease(uri, payload.value);
      continue;
    }
    if (
      resolved?.contentSize !== null &&
      resolved?.contentSize !== undefined &&
      totalImageBytes + resolved.contentSize > INCOMING_SHARE_MAX_TOTAL_IMAGE_BYTES
    ) {
      if (!warnedTotalImageLimit) {
        warnings.push("Shared images exceed the 10 MB total attachment limit.");
        warnedTotalImageLimit = true;
      }
      markOwnedUrisForRelease(uri, payload.value);
      continue;
    }

    try {
      const base64 = await input.fileReader.readBase64(uri);
      // Provider metadata is only a preflight hint. The encoded bytes are the
      // durable attachment we persist and send, so they are authoritative for
      // both limit enforcement and the stored size.
      const sizeBytes = estimateBase64ByteSize(base64);
      if (sizeBytes <= 0 || sizeBytes > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
        warnings.push(
          `'${resolved?.originalName ?? fallbackName(uri, index, mimeType)}' exceeds the 10 MB attachment limit.`,
        );
        markOwnedUrisForRelease(uri, payload.value);
        continue;
      }
      if (totalImageBytes + sizeBytes > INCOMING_SHARE_MAX_TOTAL_IMAGE_BYTES) {
        if (!warnedTotalImageLimit) {
          warnings.push("Shared images exceed the 10 MB total attachment limit.");
          warnedTotalImageLimit = true;
        }
        markOwnedUrisForRelease(uri, payload.value);
        continue;
      }
      const dataUrl = `data:${mimeType};base64,${base64}`;
      attachments.push({
        id: `${input.id}:image:${index}`,
        type: "image",
        name: resolved?.originalName ?? fallbackName(uri, index, mimeType),
        mimeType,
        sizeBytes,
        dataUrl,
        // previewUri intentionally stays absent. The UI falls back to dataUrl,
        // so persisted incoming shares contain these large bytes only once.
      });
      totalImageBytes += sizeBytes;
      markOwnedUrisForRelease(uri, payload.value);
    } catch (cause) {
      // A read failure can be transient. Abort the whole handoff without
      // releasing any source files so the native payload remains retryable.
      throw new Error(`Could not read '${fallbackName(uri, index, mimeType)}'.`, {
        cause,
      });
    }
  }

  await releaseOwnedFiles(input.fileReader, [...ownedUrisToRelease]);

  return {
    schemaVersion: 1,
    id: input.id,
    createdAt: input.createdAt,
    text: sharedText(input.payloads),
    attachments,
    warnings,
  };
}

export function hasIncomingShareContent(draft: IncomingShareDraft): boolean {
  return draft.text.trim().length > 0 || draft.attachments.length > 0;
}
