import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@notcodex/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { resolveCliAuthConfig } from "../cli/config.ts";
import { resolveSettingsPaths } from "../cli/theme.ts";

const resolve = (baseDir: string) =>
  resolveCliAuthConfig({ baseDir: Option.some(baseDir) }, Option.none());

it.layer(Layer.merge(NodeServices.layer, NetService.layer))("refuseEarlierData", (it) => {
  it.effect("stops in a folder of the earlier app and leaves it as it was", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-earlier-data-" });
      const stateDir = path.join(baseDir, "userdata");
      yield* fs.makeDirectory(stateDir);
      yield* fs.writeFileString(path.join(stateDir, "state.sqlite"), "earlier database");
      yield* fs.writeFileString(path.join(stateDir, "settings.json"), "{}");
      const before = yield* fs.readDirectory(baseDir, { recursive: true });

      // The theme command writes settings.json without a server, so it has its own check.
      for (const command of [
        Effect.asVoid(resolve(baseDir)),
        Effect.asVoid(resolveSettingsPaths(Option.some(baseDir))),
      ]) {
        const { cause } = yield* Effect.flip(command);
        assert.include(String(cause), "holds the data of an earlier Not Codex app");
        assert.include(String(cause), stateDir);
      }
      assert.deepEqual(yield* fs.readDirectory(baseDir, { recursive: true }), before);
    }).pipe(Effect.scoped),
  );

  it.effect("starts in an empty folder and beside a database of this version", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-earlier-data-" });
      const { stateDir, dbPath } = yield* resolve(baseDir);
      yield* fs.writeFileString(path.join(stateDir, "state.sqlite"), "copied by a person");
      yield* fs.writeFileString(dbPath, "");
      assert.equal((yield* resolve(baseDir)).dbPath, dbPath);
    }).pipe(Effect.scoped),
  );
});
