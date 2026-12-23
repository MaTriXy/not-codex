import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

const probe = `
  import {registerHooks} from "node:module";
  import {pathToFileURL} from "node:url";
  const deferred = new Set([
    "server.ts", "serverRuntimeStartup.ts", "orchestration/runtimeLayer.ts",
    "orchestration/Layers/OrchestrationEngine.ts", "cli/projectOffline.ts",
  ].map(name => pathToFileURL("src/" + name).href));
  const loaded = [];
  registerHooks({load(url, context, nextLoad) {
    if (deferred.has(url)) loaded.push(url);
    return nextLoad(url,context);
  }});
  const {makeCli} = await import("./src/bin.ts");
  makeCli({cloudEnabled:true});
  console.log("loaded:" + loaded.join(","));
`;

it.live(
  "building the CLI leaves server and offline project orchestration unloaded",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const stdout = yield* spawner.string(
        ChildProcess.make(process.execPath, ["--input-type=module", "-e", probe], {
          cwd: path.resolve(import.meta.dirname, "../.."),
        }),
      );
      assert.equal(stdout.trim().split("\n").at(-1), "loaded:");
    }).pipe(Effect.provide(NodeServices.layer)),
  20000,
);
