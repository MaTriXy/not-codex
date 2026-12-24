import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { makeClaudeMeter, compactionMeter } from "./ClaudeContextMeter.ts";

it.layer(NodeServices.layer)("Claude context meter", (it) => {
  it.effect(
    "refreshes settings per turn and respects model overrides and disabled compaction",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped();
        const dir = path.join(cwd, ".claude");
        yield* fs.makeDirectory(dir);
        yield* fs.makeDirectory(path.join(cwd, ".git"));
        const config = { homePath: "", autoCompactWindow: "" };
        const env = { CLAUDE_CONFIG_DIR: "profile" };
        yield* fs.makeDirectory(path.join(cwd, "profile"));
        yield* fs.writeFileString(
          path.join(cwd, "profile", "settings.json"),
          '{"autoCompactWindow":200000}',
        );
        const read = yield* makeClaudeMeter(config, env, cwd, undefined);
        assert.equal(yield* read("sonnet"), 200000);
        const local = path.join(dir, "settings.local.json");
        yield* fs.writeFileString(
          local,
          '{"autoCompactWindow":300000,"modelSettings":{"sonnet":{"autoCompactWindow":150000},"opus":{"autoCompactWindow":"auto"}}}',
        );
        assert.equal(yield* read("sonnet[1m]"), 150000);
        assert.equal(yield* read("opus"), undefined);
        assert.equal(yield* read("other"), 300000);
        yield* fs.writeFileString(local, '{"autoCompactEnabled":false}');
        assert.equal(yield* read("sonnet"), undefined);
        const enabled = yield* makeClaudeMeter(config, env, cwd, {
          autoCompactEnabled: true,
          env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "0.5M" },
        });
        assert.equal(yield* enabled("sonnet"), 500000);
        yield* fs.writeFileString(local, '{"env":{"DISABLE_COMPACT":" ON "}}');
        assert.equal(yield* enabled("sonnet"), undefined);
        yield* fs.writeFileString(local, "malformed");
        assert.equal(yield* read("sonnet"), 200000);
        assert.deepEqual(compactionMeter(200000, 200000), {});
        assert.deepEqual(compactionMeter(200000, undefined), {
          compactsAutomatically: true,
          autoCompactThreshold: 167000,
        });
      }),
  );
  it.effect("reads the main checkout local window for a linked worktree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(root, "main", ".claude");
      const target = path.join(root, "main", ".git", "worktrees", "linked");
      const worktree = path.join(root, "linked");
      const cwd = path.join(worktree, "sub");
      for (const d of [target, dir, path.join(cwd, ".claude")])
        yield* fs.makeDirectory(d, { recursive: true });
      yield* fs.writeFileString(path.join(worktree, ".git"), "gitdir: " + target);
      yield* fs.writeFileString(path.join(target, "gitdir"), path.join(worktree, ".git"));
      yield* fs.writeFileString(
        path.join(dir, "settings.local.json"),
        '{"autoCompactWindow":400000}',
      );
      yield* fs.writeFileString(
        path.join(cwd, ".claude", "settings.local.json"),
        '{"autoCompactWindow":200000}',
      );
      const create = makeClaudeMeter({ homePath: root, autoCompactWindow: "" }, {}, cwd, undefined);
      const read = yield* create.pipe(Effect.provideService(HostProcessPlatform, "linux"));
      assert.equal(yield* read("sonnet"), 400000);
      const onWindows = yield* create.pipe(Effect.provideService(HostProcessPlatform, "win32"));
      assert.equal(yield* onWindows("sonnet"), 200000);
    }),
  );
});
