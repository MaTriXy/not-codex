// oxlint-disable effecttsgo/node-builtin-import -- Effect cannot open a file without following links.
import * as HostProcess from "@notcodex/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  buildOpenKrittSnapshotManifest,
  openKrittSnapshotDigest,
  openVerifiedSnapshotFile,
  type OpenKrittSnapshotManifest,
} from "./snapshot.ts";

/** `detail` is shown to people. It holds no path outside the project. */
export class SnapshotFolderError extends Schema.TaggedError<SnapshotFolderError>()(
  "SnapshotFolderError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

const isSnapshotError = Schema.is(SnapshotFolderError);
const snapshotError = (detail: string, cause?: unknown) =>
  new SnapshotFolderError(cause === undefined ? { detail } : { detail, cause });
const attempt = <A>(detail: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => (isSnapshotError(cause) ? cause : snapshotError(detail, cause)),
  });

const MAX_FILES = 50_000;
const MAX_BYTES = 512 * 1024 * 1024;
const STAGING_PREFIX = ".notcodex-open-kritt-snapshot-";
const SNAPSHOT_ID = /^notcodex-[a-f0-9]{32}$/;
/** Another server can use the same folder, so only what nobody can still need is removed. */
const ORPHAN_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

const isMissing = (cause: unknown) =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";

const manifestOf = (workspaceRoot: string, hashContents: boolean) =>
  attempt("The files of the project could not be read, or there are too many.", () =>
    buildOpenKrittSnapshotManifest({
      sourceRoot: workspaceRoot,
      maxFiles: MAX_FILES,
      maxBytes: MAX_BYTES,
      hashContents,
    }),
  );

function isPathWithin(parent: string, child: string): boolean {
  const relative = NodePath.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${NodePath.sep}`));
}

/** The real path of a folder that perhaps does not exist yet: links in the part that exists count. */
async function realFolder(folder: string): Promise<string> {
  try {
    return await NodeFSP.realpath(folder);
  } catch (cause) {
    const parent = NodePath.dirname(folder);
    if (!isMissing(cause) || parent === folder) throw cause;
    return NodePath.join(await realFolder(parent), NodePath.basename(folder));
  }
}

async function assertSnapshotRootOutsideWorkspace(
  snapshotRoot: string,
  workspaceRoot: string,
): Promise<void> {
  const workspace = NodePath.resolve(workspaceRoot);
  const snapshots = NodePath.resolve(snapshotRoot);
  if (isPathWithin(workspace, snapshots)) {
    throw snapshotError("The folder for snapshots must be outside the project.");
  }
  // Existing symlinks can make lexically separate paths alias the workspace.
  // Check their real identities before manifest enumeration follows either.
  const [realWorkspace, realSnapshots] = await Promise.all([
    realFolder(workspace),
    realFolder(snapshots),
  ]);
  if (isPathWithin(realWorkspace, realSnapshots)) {
    throw snapshotError("The folder for snapshots must be outside the project.");
  }
}

/**
 * Copies the reviewed files and returns the manifest digest of what was actually
 * written. Hashing here rather than in a separate pass removes a full extra read
 * of the tree while keeping the confirmation bound to the copied bytes.
 *
 * Exported for the adversarial replacement-race test.
 */
export async function copyReviewedSnapshot(
  sourceRoot: string,
  targetRoot: string,
  manifest: OpenKrittSnapshotManifest,
  runtime: {
    readonly platform: NodeJS.Platform;
    readonly noFollowOpenFlag: number;
  },
): Promise<string> {
  // Windows does not expose an O_NOFOLLOW equivalent through Node. Opening a
  // reviewed path there would follow a symlink swapped in after preview and
  // make the descriptor stat describe the outside target. Until a Windows-safe
  // handle identity check is available, snapshots must fail closed.
  if (
    runtime.platform === "win32" ||
    !Number.isInteger(runtime.noFollowOpenFlag) ||
    runtime.noFollowOpenFlag <= 0
  ) {
    throw new Error("Snapshot publication requires no-follow file opens.");
  }
  const digestEntries: Array<{ readonly path: string; readonly contentDigest: string }> = [];
  const byteBudget = Math.min(MAX_BYTES, manifest.byteCount);
  let copiedBytes = 0;
  await NodeFSP.mkdir(targetRoot, { recursive: true });
  for (const relativePath of manifest.includedPaths) {
    const target = NodePath.join(targetRoot, relativePath);
    // Open with O_NOFOLLOW and copy from the resulting descriptor. lstat+copyFile
    // would let a concurrent process replace a reviewed regular file with a
    // symlink between the check and the copy, pulling a file from outside the
    // workspace into a snapshot that is forwarded to the model provider.
    let opened: Awaited<ReturnType<typeof openVerifiedSnapshotFile>>;
    try {
      opened = await openVerifiedSnapshotFile(sourceRoot, relativePath, runtime.noFollowOpenFlag);
    } catch {
      throw new Error(`Snapshot source changed: ${relativePath}`);
    }
    try {
      const { handle, stat } = opened;
      await opened.revalidate();
      const remainingBytes = byteBudget - copiedBytes;
      if (stat.size > remainingBytes) {
        throw new Error(`Snapshot byte limit exceeded while copying: ${relativePath}`);
      }
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      const targetHandle = await NodeFSP.open(target, "wx", 0o600);
      const digest = NodeCrypto.createHash("sha256");
      let fileBytes = 0;
      try {
        // Read one bounded chunk at a time from the already validated
        // descriptor. The extra byte of allowance detects growth after stat()
        // without allocating or writing an unbounded replacement file.
        while (true) {
          const remaining = remainingBytes - fileBytes;
          const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, remaining + 1)));
          const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
          if (bytesRead === 0) break;
          if (bytesRead > remaining) {
            throw new Error(`Snapshot byte limit exceeded while copying: ${relativePath}`);
          }
          const chunk = buffer.subarray(0, bytesRead);
          let written = 0;
          while (written < chunk.byteLength) {
            const result = await targetHandle.write(
              chunk,
              written,
              chunk.byteLength - written,
              null,
            );
            if (result.bytesWritten === 0)
              throw new Error(`Snapshot copy stalled: ${relativePath}`);
            written += result.bytesWritten;
          }
          digest.update(chunk);
          fileBytes += bytesRead;
        }
      } catch (cause) {
        await targetHandle.close().catch(() => undefined);
        await NodeFSP.rm(target, { force: true }).catch(() => undefined);
        throw cause;
      }
      await targetHandle.close();
      copiedBytes += fileBytes;
      digestEntries.push({
        path: relativePath,
        contentDigest: digest.digest("hex"),
      });
    } finally {
      await opened.handle.close();
    }
  }
  return openKrittSnapshotDigest(digestEntries);
}

/** Reviewed copies of project files, in the folder that Open Kritt reads. One for each server. */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  // The time of a folder does not change while its files are copied, so age alone cannot tell a
  // slow copy from what a stopped server left.
  const staging = new Set<string>();

  /** The real folder of the project. People can open a project through a link, but no link in it is followed. */
  const projectFolder = (root: string, workspaceRoot: string) =>
    attempt("The folder of the project or of the snapshots could not be checked.", async () => {
      await assertSnapshotRootOutsideWorkspace(root, workspaceRoot);
      return NodeFSP.realpath(workspaceRoot);
    });

  return {
    /** What a snapshot would hold. The digest names these exact files. */
    preview: Effect.fn("SnapshotFolder.preview")(function* (root: string, workspaceRoot: string) {
      return yield* manifestOf(yield* projectFolder(root, workspaceRoot), true);
    }),
    /** Copies the files that a person confirmed. Fails when they changed after that. */
    create: Effect.fn("SnapshotFolder.create")(function* (
      root: string,
      workspaceRoot: string,
      confirmedDigest: string,
    ) {
      const project = yield* projectFolder(root, workspaceRoot);
      const manifest = yield* manifestOf(project, false);
      const snapshotId = `notcodex-${NodeCrypto.randomUUID().replaceAll("-", "")}`;
      // Next to its last place, so that the rename at the end happens at once.
      const temporary = yield* attempt("The folder for snapshots cannot be written.", async () => {
        await NodeFSP.mkdir(root, { recursive: true });
        const folder = await NodeFSP.mkdtemp(NodePath.join(root, STAGING_PREFIX));
        staging.add(NodePath.basename(folder));
        return folder;
      });
      return yield* Effect.gen(function* () {
        const digest = yield* attempt("The files could not be copied.", () =>
          copyReviewedSnapshot(project, temporary, manifest, {
            platform,
            noFollowOpenFlag: NodeFS.constants.O_NOFOLLOW,
          }),
        );
        if (digest !== confirmedDigest) {
          return yield* snapshotError(
            "The project changed after you looked at the files. Look at them again.",
          );
        }
        yield* attempt("The snapshot could not be saved.", () =>
          NodeFSP.rename(temporary, NodePath.join(root, snapshotId)),
        );
        return snapshotId;
      }).pipe(
        Effect.ensuring(
          attempt("cleanup", () => NodeFSP.rm(temporary, { recursive: true, force: true })).pipe(
            Effect.ignore,
            Effect.andThen(Effect.sync(() => staging.delete(NodePath.basename(temporary)))),
          ),
        ),
      );
    }),
    remove: Effect.fn("SnapshotFolder.remove")(function* (root: string, snapshotId: string) {
      if (!SNAPSHOT_ID.test(snapshotId)) return yield* snapshotError("This is not a snapshot.");
      yield* attempt("The snapshot could not be removed.", () =>
        NodeFSP.rm(NodePath.join(root, snapshotId), { recursive: true, force: true }),
      );
    }),
    /** Removes what a stopped server left. It touches only folders with names that we make. */
    removeOrphans: Effect.fn("SnapshotFolder.removeOrphans")(function* (
      root: string,
      known: ReadonlySet<string>,
    ) {
      const names = yield* attempt("The snapshots could not be listed.", () =>
        NodeFSP.readdir(root).catch((cause: unknown) => {
          if (isMissing(cause)) return [];
          throw cause;
        }),
      );
      const before = (yield* Clock.currentTimeMillis) - ORPHAN_AGE_MS;
      const orphans = names.filter(
        (name) =>
          !staging.has(name) &&
          (name.startsWith(STAGING_PREFIX) || (SNAPSHOT_ID.test(name) && !known.has(name))),
      );
      const removed: Array<string> = [];
      for (const name of orphans) {
        const folder = NodePath.join(root, name);
        const stat = yield* attempt("The snapshot could not be read.", () => NodeFSP.lstat(folder));
        if (stat.mtimeMs > before) continue;
        yield* attempt("The snapshot could not be removed.", () =>
          NodeFSP.rm(folder, { recursive: true, force: true }),
        );
        removed.push(name);
      }
      return removed;
    }),
  };
});
