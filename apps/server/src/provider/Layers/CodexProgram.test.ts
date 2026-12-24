import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { makeCodexProgramWatcher, watchCodexPath } from "./CodexProgram.ts";

it.layer(NodeServices.layer)("Codex program replacement", (it) => {
  it.effect("detects atomic replacement and removal but ignores unknown initial paths", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const exe = path.join(root, "codex");
      const unknown = yield* watchCodexPath(fs, exe);
      yield* fs.writeFileString(exe, "first");
      expect(yield* unknown).toBe(false);
      const missing = yield* watchCodexPath(fs, exe + ".missing", true);
      expect(yield* missing).toBe(true);
      const replaced = yield* watchCodexPath(fs, exe);
      expect(yield* replaced).toBe(false);
      yield* fs.writeFileString(exe + ".new", "other");
      yield* fs.rename(exe + ".new", exe);
      expect(yield* replaced).toBe(true);
      const removed = yield* watchCodexPath(fs, exe);
      yield* fs.remove(exe);
      expect(yield* removed).toBe(true);
    }),
  );
  it.effect("observes a running Linux executable across unlink", () =>
    Effect.gen(function* () {
      if ((yield* HostProcessPlatform) !== "linux") return;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const exe = root + "/codex";
      yield* fs.copyFile("/bin/sleep", exe);
      yield* fs.chmod(exe, 0o700);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(ChildProcess.make(exe, ["15"]));
      const watch = yield* makeCodexProgramWatcher();
      const changed = yield* watch(child.pid);
      expect(yield* changed).toBe(false);
      yield* fs.remove(exe);
      expect(yield* changed).toBe(true);
      expect(yield* yield* watch(child.pid)).toBe(true);
      expect(yield* child.isRunning).toBe(true);
    }),
  );
});
