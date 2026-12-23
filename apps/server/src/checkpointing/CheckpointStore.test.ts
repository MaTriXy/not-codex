// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ThreadId, type VcsError } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import { describe, expect } from "vite-plus/test";

import { checkpointRefForThreadTurn } from "./Utils.ts";
import * as CheckpointStore from "./CheckpointStore.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ServerConfig from "../config.ts";

const ServerConfigLayer = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "notcodex-checkpoint-store-test-",
});
const VcsProcessTestLayer = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));
const VcsDriverTestLayer = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcessTestLayer));
const CheckpointStoreTestLayer = CheckpointStore.layer.pipe(
  Layer.provideMerge(VcsDriverTestLayer),
  Layer.provideMerge(NodeServices.layer),
);
const TestLayer = CheckpointStoreTestLayer.pipe(
  Layer.provideMerge(VcsProcessTestLayer),
  Layer.provideMerge(VcsDriverTestLayer),
  Layer.provideMerge(ServerConfigLayer),
  Layer.provideMerge(NodeServices.layer),
);

function makeTmpDir(
  prefix = "checkpoint-store-test-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });
}

function writeTextFile(
  filePath: string,
  contents: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(filePath, contents);
  });
}

function git(
  cwd: string,
  args: ReadonlyArray<string>,
): Effect.Effect<string, VcsError, VcsProcess.VcsProcess> {
  return Effect.gen(function* () {
    const process = yield* VcsProcess.VcsProcess;
    const result = yield* process.run({
      operation: "CheckpointStore.test.git",
      command: "git",
      cwd,
      args,
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });
}

function initRepoWithCommit(
  cwd: string,
): Effect.Effect<
  void,
  VcsError | PlatformError.PlatformError,
  VcsProcess.VcsProcess | FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    yield* git(cwd, ["init"]);
    yield* git(cwd, ["config", "user.email", "test@test.com"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
    yield* writeTextFile(NodePath.join(cwd, "README.md"), "# test\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial commit"]);
  });
}

function buildLargeText(lineCount = 5_000): string {
  return Array.from({ length: lineCount }, (_, index) => `line ${String(index).padStart(5, "0")}`)
    .join("\n")
    .concat("\n");
}

it.layer(TestLayer)("CheckpointStore.layer", (it) => {
  describe("submodule checkpoints", () => {
    const addSubmodule = Effect.fn("addSubmodule")(function* (
      cwd: string,
      source: string,
      name: string,
    ) {
      yield* git(cwd, ["-c", "protocol.file.allow=always", "submodule", "add", source, name]);
      yield* git(cwd, ["commit", "-m", "Add submodule"]);
      return NodePath.join(cwd, name);
    });

    it.effect(
      "keeps the recovery ref and saved staging if another Git operation blocks recovery",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* makeTmpDir();
          yield* initRepoWithCommit(cwd);
          const checkpointRef = checkpointRefForThreadTurn(ThreadId.make("retain"), 0);
          yield* store.captureCheckpoint({ cwd, checkpointRef });
          yield* writeTextFile(NodePath.join(cwd, "README.md"), "index content\n");
          yield* git(cwd, ["add", "README.md"]);
          yield* writeTextFile(NodePath.join(cwd, "README.md"), "working content\n");
          const gitDir = NodePath.join(cwd, ".git");
          const lock = NodePath.join(gitDir, "index.lock");
          const failure = yield* Effect.gen(function* () {
            expect(yield* store.rewindCheckpoint({ cwd, checkpointRef })).toBe(true);
            yield* writeTextFile(lock, "other process");
            return yield* Effect.fail("provider rejected");
          }).pipe(Effect.scoped, Effect.flip);
          expect(failure).toBe("provider rejected");
          expect(yield* fs.readFileString(lock)).toBe("other process");
          const ref = yield* git(cwd, [
            "for-each-ref",
            "--format=%(refname)",
            "refs/notcodex/checkpoints/pre-rewind",
          ]);
          expect(yield* git(cwd, ["show", ref + ":README.md"])).toBe("working content");
          const dirs = (yield* fs.readDirectory(gitDir)).filter((name) =>
            name.startsWith("notcodex-pre-rewind-"),
          );
          expect(dirs).toHaveLength(1);
          const process = yield* VcsProcess.VcsProcess;
          const saved = yield* process.run({
            operation: "CheckpointStore.test.savedIndex",
            command: "git",
            cwd,
            args: ["show", ":README.md"],
            env: { GIT_INDEX_FILE: NodePath.join(gitDir, dirs[0]!, "index") },
            timeoutMs: 10000,
          });
          expect(saved.stdout).toBe("index content\n");
        }),
      20000,
    );

    it.effect(
      "refuses a rewind before touching the parent when a child index is locked",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          for (const dir of [cwd, source]) yield* initRepoWithCommit(dir);
          const child = yield* addSubmodule(cwd, source, "lib");
          const checkpointRef = checkpointRefForThreadTurn(ThreadId.make("locked"), 0);
          yield* store.captureCheckpoint({ cwd, checkpointRef });
          yield* writeTextFile(NodePath.join(cwd, "README.md"), "pending\n");
          yield* git(cwd, ["add", "README.md"]);
          const lock = NodePath.resolve(
            child,
            yield* git(child, ["rev-parse", "--git-path", "index.lock"]),
          );
          yield* writeTextFile(lock, "busy");
          const failure = yield* store
            .rewindCheckpoint({ cwd, checkpointRef })
            .pipe(Effect.scoped, Effect.flip);
          expect(failure.message).toContain("index is locked");
          expect(yield* fs.readFileString(lock)).toBe("busy");
          expect(yield* git(cwd, ["show", ":README.md"])).toBe("pending");
          expect(yield* fs.readFileString(NodePath.join(cwd, "README.md"))).toBe("pending\n");
          expect(
            yield* git(cwd, ["for-each-ref", "--format=%(refname)", "refs/notcodex"]),
          ).not.toContain("pre-rewind");
        }),
      20000,
    );

    it.effect(
      "restores intent-to-add and the split index in a linked worktree",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const parent = yield* makeTmpDir();
          yield* initRepoWithCommit(parent);
          const cwd = NodePath.join(parent, "linked");
          yield* git(parent, ["worktree", "add", "--detach", cwd]);
          const checkpointRef = checkpointRefForThreadTurn(ThreadId.make("split"), 0);
          yield* store.captureCheckpoint({ cwd, checkpointRef });
          yield* writeTextFile(NodePath.join(cwd, "new.txt"), "intent\n");
          yield* git(cwd, ["add", "-N", "new.txt"]);
          yield* git(cwd, ["update-index", "--split-index"]);
          const before = yield* git(cwd, ["status", "--porcelain=v1", "-z"]);
          const failure = yield* Effect.gen(function* () {
            expect(yield* store.rewindCheckpoint({ cwd, checkpointRef })).toBe(true);
            expect(yield* git(cwd, ["status", "--porcelain=v1", "-z"])).toBe("");
            return yield* Effect.fail("rewind rejected");
          }).pipe(Effect.scoped, Effect.flip);
          expect(failure).toBe("rewind rejected");
          expect(yield* git(cwd, ["status", "--porcelain=v1", "-z"])).toBe(before);
          expect(yield* git(cwd, ["show", ":new.txt"])).toBe("");
          expect(yield* git(parent, ["diff", "--cached", "--name-only"])).toBe("");
        }),
      20000,
    );

    it.effect(
      "captures, diffs, restores and removes nested snapshots even after .gitmodules disappears",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const fs = yield* FileSystem.FileSystem;
          const root = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          const leaf = yield* makeTmpDir();
          for (const cwd of [root, source, leaf]) yield* initRepoWithCommit(cwd);
          yield* addSubmodule(source, leaf, "nested");
          const library = yield* addSubmodule(root, source, "lib with spaces");
          yield* git(library, [
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "update",
            "--init",
          ]);
          const nested = NodePath.join(library, "nested");
          const thread = ThreadId.make("thread-submodules");
          const baseline = checkpointRefForThreadTurn(thread, 0);
          const checkpointRef = checkpointRefForThreadTurn(thread, 1);
          yield* store.captureCheckpoint({ cwd: root, checkpointRef: baseline });
          yield* writeTextFile(NodePath.join(library, "README.md"), "captured\n");
          yield* writeTextFile(NodePath.join(nested, "new.txt"), "nested change\n");
          const children = yield* store.captureCheckpoint({ cwd: root, checkpointRef });
          expect(children.map((child) => child.path)).toEqual([
            "lib with spaces",
            "lib with spaces/nested",
          ]);
          const diff = yield* store.diffCheckpoints({
            cwd: root,
            fromCheckpointRef: baseline,
            toCheckpointRef: checkpointRef,
            ignoreWhitespace: false,
          });
          expect(diff).toContain("b/lib with spaces/README.md");
          expect(diff).toContain("b/lib with spaces/nested/new.txt");
          expect(diff).toContain("+nested change");
          for (const cwd of [root, library, nested]) {
            expect(yield* store.hasCheckpointRef({ cwd, checkpointRef })).toBe(true);
            expect(yield* git(cwd, ["diff", "--cached", "--name-only"])).toBe("");
            yield* writeTextFile(NodePath.join(cwd, "README.md"), "edited\n");
            yield* writeTextFile(NodePath.join(cwd, "other.txt"), "temp\n");
          }
          yield* fs.remove(NodePath.join(nested, "new.txt"));
          expect(yield* store.restoreCheckpoint({ cwd: root, checkpointRef })).toBe(true);
          expect(yield* fs.readFileString(NodePath.join(library, "README.md"))).toBe("captured\n");
          expect(yield* fs.readFileString(NodePath.join(nested, "new.txt"))).toBe(
            "nested change\n",
          );
          yield* fs.remove(NodePath.join(root, ".gitmodules"));
          yield* store.deleteCheckpointRefs({ cwd: root, checkpointRefs: [checkpointRef] });
          for (const cwd of [root, library, nested]) {
            expect(yield* fs.exists(NodePath.join(cwd, "other.txt"))).toBe(false);
            expect(yield* store.hasCheckpointRef({ cwd, checkpointRef })).toBe(false);
            expect(yield* store.hasCheckpointRef({ cwd, checkpointRef: baseline })).toBe(true);
          }
        }),
      20_000,
    );

    it.effect(
      "limits snapshots to the workspace and never falls back to HEAD in an uncaptured child",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const fs = yield* FileSystem.FileSystem;
          const root = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          yield* initRepoWithCommit(root);
          yield* initRepoWithCommit(source);
          const outside = yield* addSubmodule(root, source, "outside");
          const child = yield* addSubmodule(root, source, "workspace/child");
          const cwd = NodePath.join(root, "workspace");
          const checkpointRef = checkpointRefForThreadTurn(ThreadId.make("nested-workspace"), 0);
          yield* store.captureCheckpoint({ cwd, checkpointRef });
          expect(yield* store.hasCheckpointRef({ cwd: outside, checkpointRef })).toBe(false);
          expect(yield* store.hasCheckpointRef({ cwd: child, checkpointRef })).toBe(true);
          yield* git(child, ["update-ref", "-d", checkpointRef]);
          yield* git(root, ["config", "submodule.recurse", "true"]);
          const file = NodePath.join(child, "README.md");
          yield* writeTextFile(file, "keep this edit\n");
          expect(yield* store.restoreCheckpoint({ cwd, checkpointRef, fallbackToHead: true })).toBe(
            true,
          );
          expect(yield* fs.readFileString(file)).toBe("keep this edit\n");
        }),
      20_000,
    );
  });

  describe("isGitRepository", () => {
    it.effect("returns false when no Git repository is detected", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const checkpointStore = yield* CheckpointStore.CheckpointStore;

        expect(yield* checkpointStore.isGitRepository(tmp)).toBe(false);
      }),
    );

    it.effect("returns true when a Git repository is detected", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;

        expect(yield* checkpointStore.isGitRepository(tmp)).toBe(true);
      }),
    );
  });

  describe("diffCheckpoints", () => {
    it.effect("returns full oversized checkpoint diffs without truncation", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-checkpoint-store");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);

        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: fromCheckpointRef,
        });
        yield* writeTextFile(NodePath.join(tmp, "README.md"), buildLargeText());
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: toCheckpointRef,
        });

        const diff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: true,
        });

        expect(diff).toContain("diff --git");
        expect(diff).not.toContain("[truncated]");
        expect(diff).toContain("+line 04999");
      }),
    );

    it.effect("can hide indentation churn when changes wrap existing lines", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const checkpointStore = yield* CheckpointStore.CheckpointStore;
        const threadId = ThreadId.make("thread-checkpoint-store-whitespace");
        const fromCheckpointRef = checkpointRefForThreadTurn(threadId, 0);
        const toCheckpointRef = checkpointRefForThreadTurn(threadId, 1);

        const componentPath = NodePath.join(tmp, "Component.tsx");
        yield* writeTextFile(
          componentPath,
          [
            "export function View() {",
            "  return (",
            "    <section>",
            "      <h1>Title</h1>",
            "      <p>Body</p>",
            "    </section>",
            "  );",
            "}",
            "",
          ].join("\n"),
        );
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: fromCheckpointRef,
        });
        yield* writeTextFile(
          componentPath,
          [
            "export function View() {",
            "  return (",
            "    <section>",
            "      {isReady ? (",
            "        <div>",
            "          <h1>Title</h1>",
            "          <p>Body</p>",
            "        </div>",
            "      ) : null}",
            "    </section>",
            "  );",
            "}",
            "",
          ].join("\n"),
        );
        yield* checkpointStore.captureCheckpoint({
          cwd: tmp,
          checkpointRef: toCheckpointRef,
        });

        const normalDiff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: false,
        });
        const whitespaceIgnoredDiff = yield* checkpointStore.diffCheckpoints({
          cwd: tmp,
          fromCheckpointRef,
          toCheckpointRef,
          ignoreWhitespace: true,
        });

        expect(normalDiff).toContain("diff --git");
        expect(normalDiff).toContain("-      <h1>Title</h1>");
        expect(normalDiff).toContain("+          <h1>Title</h1>");
        expect(whitespaceIgnoredDiff).toContain("diff --git");
        expect(whitespaceIgnoredDiff).toContain("+      {isReady ? (");
        expect(whitespaceIgnoredDiff).toContain("+        <div>");
        expect(whitespaceIgnoredDiff).not.toContain("-      <h1>Title</h1>");
        expect(whitespaceIgnoredDiff).not.toContain("+          <h1>Title</h1>");
      }),
    );
  });
});
