import { composerAttachmentFileReferenceKey } from "../../lib/composerAttachmentFiles";
import * as Schema from "effect/Schema";

import { cleanupAtomicWriteTemporaries, writeFileAtomically } from "../../lib/atomic-file-write";
import { decodeIncomingShareDraft, type IncomingShareDraft } from "./incoming-share-model";

const INCOMING_SHARE_DIRECTORY = "incoming-shares";
export const INCOMING_SHARE_MAX_STORED_DRAFTS = 2;
export const INCOMING_SHARE_MAX_STORED_BYTES = 24 * 1024 * 1024;

interface IncomingShareStorageFile {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number | null;
}

interface RemovableIncomingShareStorageFile {
  readonly delete: () => void;
}

interface ReadableIncomingShareStorageFile extends IncomingShareStorageFile {
  readonly text: () => Promise<string>;
}

interface ClassifiedIncomingShareStorageFile<T> {
  readonly file: T;
  readonly draft: IncomingShareDraft;
}

interface DiscardedIncomingShareStorageFile<T> {
  readonly file: T;
  readonly cause: unknown | null;
}

export function pruneIncomingShareStorageOverflow(
  files: ReadonlyArray<RemovableIncomingShareStorageFile>,
  options: { readonly failOnError: boolean; readonly onError: (cause: unknown) => void },
): void {
  for (const file of files) {
    try {
      file.delete();
    } catch (cause) {
      if (options.failOnError) {
        throw cause;
      }
      options.onError(cause);
    }
  }
}

export async function classifyIncomingShareStorageFiles<T extends ReadableIncomingShareStorageFile>(
  files: ReadonlyArray<T>,
): Promise<{
  readonly retained: ReadonlyArray<ClassifiedIncomingShareStorageFile<T>>;
  readonly discarded: ReadonlyArray<DiscardedIncomingShareStorageFile<T>>;
}> {
  const reserved: ClassifiedIncomingShareStorageFile<T>[] = [];
  const validUnreservedFiles: T[] = [];
  const discarded: DiscardedIncomingShareStorageFile<T>[] = [];
  const newestFirst = [...files].sort(
    (left, right) =>
      (right.lastModified ?? 0) - (left.lastModified ?? 0) || right.name.localeCompare(left.name),
  );

  // Reservations are durable transactions whose native handoffs may already
  // be acknowledged. Decode candidates before applying retention so an older
  // reserved draft can never be evicted solely by newer queue traffic. Only
  // reserved drafts remain hydrated after this pass; ordinary candidates are
  // decoded again only if they fit the capacity left by reservations.
  for (const file of newestFirst) {
    try {
      const draft = decodeIncomingShareDraft(JSON.parse(await file.text()) as unknown);
      if (draft.destination) {
        reserved.push({ file, draft });
      } else {
        validUnreservedFiles.push(file);
      }
    } catch (cause) {
      discarded.push({ file, cause });
    }
  }

  const retained: ClassifiedIncomingShareStorageFile<T>[] = [...reserved];
  let retainedBytes = reserved.reduce((total, { file }) => total + Math.max(0, file.size), 0);
  for (const file of validUnreservedFiles) {
    const size = Math.max(0, file.size);
    if (
      retained.length >= INCOMING_SHARE_MAX_STORED_DRAFTS ||
      retainedBytes + size > INCOMING_SHARE_MAX_STORED_BYTES
    ) {
      discarded.push({ file, cause: null });
      continue;
    }

    try {
      const draft = decodeIncomingShareDraft(JSON.parse(await file.text()) as unknown);
      retained.push({ file, draft });
      retainedBytes += size;
    } catch (cause) {
      // A concurrent filesystem change must not let a now-invalid candidate
      // consume capacity or displace a valid older item.
      discarded.push({ file, cause });
    }
  }

  return { retained, discarded };
}

export class IncomingShareStorageError extends Schema.TaggedErrorClass<IncomingShareStorageError>()(
  "IncomingShareStorageError",
  {
    operation: Schema.Literals(["load", "write", "remove"]),
    shareId: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Incoming share storage operation ${this.operation} failed for ${this.shareId ?? "unknown"}.`;
  }
}

function fileName(shareId: string): string {
  return `${encodeURIComponent(shareId)}.json`;
}

async function getDirectory() {
  const { Directory, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, INCOMING_SHARE_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

async function getFile(shareId: string) {
  const { File } = await import("expo-file-system");
  return new File(await getDirectory(), fileName(shareId));
}

// Delay importing the draft store until a file leaves the inbox. Its
// reference scan protects copies still in another share, a draft or the outbox.
function releaseFileCopies(draft: IncomingShareDraft) {
  if (!draft.attachments.some((a) => a.type === "file")) return;
  void import("../../state/use-composer-drafts")
    .then(({ scheduleUnusedComposerAttachmentCleanup }) =>
      scheduleUnusedComposerAttachmentCleanup(draft.attachments),
    )
    .catch((error) => console.warn("[incoming-share] file cleanup unavailable", error));
}

async function boundedPersistedDrafts(options: { readonly failOnPruneError: boolean }) {
  const { File } = await import("expo-file-system");
  const entries = (await getDirectory()).list();
  const files = entries.filter((entry) => entry instanceof File);
  cleanupAtomicWriteTemporaries({
    entries: files.map((entry) => ({ name: entry.name, remove: () => entry.delete() })),
    isTemporaryName: (name) => /\.json\.[^.]+\.tmp$/.test(name),
    onError: (cause) =>
      console.warn(
        "[incoming-share] could not remove interrupted temporary",
        new IncomingShareStorageError({ operation: "remove", shareId: null, cause }),
      ),
  });
  const persistedFiles = files.filter((entry) => entry.name.endsWith(".json"));
  const boundedFiles = await classifyIncomingShareStorageFiles(persistedFiles);
  for (const discarded of boundedFiles.discarded) {
    if (discarded.cause !== null) {
      console.warn(
        "[incoming-share] removing invalid persisted share",
        new IncomingShareStorageError({ operation: "load", shareId: null, cause: discarded.cause }),
      );
    }
  }
  for (const { file, cause } of boundedFiles.discarded) {
    if (cause !== null) continue;
    try {
      const draft = decodeIncomingShareDraft(JSON.parse(await file.text()) as unknown);
      if (draft.attachments.some((a) => a.type === "file")) releaseFileCopies(draft);
    } catch (error) {
      console.warn("[incoming-share] failed to read an evicted draft", error);
    }
  }
  pruneIncomingShareStorageOverflow(
    boundedFiles.discarded.map(({ file }) => file),
    {
      failOnError: options.failOnPruneError,
      onError: (cause) =>
        console.warn(
          "[incoming-share] could not prune an overflowing persisted share",
          new IncomingShareStorageError({ operation: "remove", shareId: null, cause }),
        ),
    },
  );
  return boundedFiles.retained;
}

export async function loadIncomingShareDrafts(): Promise<ReadonlyArray<IncomingShareDraft>> {
  try {
    const drafts = (await boundedPersistedDrafts({ failOnPruneError: false })).map(
      ({ draft }) => draft,
    );
    return drafts.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  } catch (cause) {
    throw new IncomingShareStorageError({ operation: "load", shareId: null, cause });
  }
}

export async function writeIncomingShareDraft(draft: IncomingShareDraft): Promise<void> {
  try {
    const { File } = await import("expo-file-system");
    const { uuidv4 } = await import("../../lib/uuid");
    const directory = await getDirectory();
    const destination = new File(directory, fileName(draft.id));
    const temporary = new File(directory, `${fileName(draft.id)}.${uuidv4()}.tmp`);
    writeFileAtomically(JSON.stringify(draft), {
      createTemporary: () => temporary.create({ intermediates: true, overwrite: false }),
      writeTemporary: (encoded) => temporary.write(encoded),
      replaceDestination: () => temporary.moveSync(destination, { overwrite: true }),
      temporaryExists: () => temporary.exists,
      removeTemporary: () => temporary.delete(),
    });
    // Admission is part of the durable write: callers never observe a
    // successful write while an overflowing queue remains authoritative.
    const retained = await boundedPersistedDrafts({ failOnPruneError: true });
    if (!retained.some(({ file }) => file.name === destination.name)) {
      throw new Error("The incoming share exceeded durable inbox admission limits.");
    }
  } catch (cause) {
    throw new IncomingShareStorageError({ operation: "write", shareId: draft.id, cause });
  }
}

export async function removeIncomingShareDraft(shareId: string): Promise<void> {
  try {
    const file = await getFile(shareId);
    if (file.exists) {
      const draft = decodeIncomingShareDraft(JSON.parse(await file.text()) as unknown);
      file.delete();
      releaseFileCopies(draft);
    }
  } catch (cause) {
    throw new IncomingShareStorageError({ operation: "remove", shareId, cause });
  }
}

// A cleanup scan is read-only. Fail closed if an inbox item cannot be read.
// Decode one item at a time so the scan never retains inline images.
export async function incomingShareFileReferences(): Promise<ReadonlySet<string>> {
  const { File } = await import("expo-file-system");
  const result = new Set<string>();
  for (const entry of (await getDirectory()).list()) {
    if (!(entry instanceof File) || !entry.name.endsWith(".json")) continue;
    const draft = decodeIncomingShareDraft(JSON.parse(await entry.text()) as unknown);
    for (const item of draft.attachments)
      if (item.type === "file") result.add(composerAttachmentFileReferenceKey(item.fileUri));
  }
  return result;
}
