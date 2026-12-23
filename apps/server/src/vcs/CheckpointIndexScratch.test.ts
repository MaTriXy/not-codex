import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { makeCheckpointIndexScratch } from "./CheckpointIndexScratch.ts";

it.layer(NodeServices.layer)("checkpoint scratch", (it) => {
  it.effect("retries locked temporary indexes and removes them even on capture failure", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      let attempts = 0;
      const scratch = makeCheckpointIndexScratch(
        {
          ...fs,
          remove: (target, options) => {
            if (++attempts < 3)
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "Busy",
                  module: "FileSystem",
                  method: "remove",
                  pathOrDescriptor: target,
                }),
              );
            return fs.remove(target, options);
          },
        },
        path,
      );
      const failure = yield* scratch(dir, (index) =>
        fs.writeFileString(index, "abc").pipe(Effect.andThen(Effect.fail("capture failed"))),
      ).pipe(Effect.flip, TestClock.withLive);
      expect(failure).toBe("capture failed");
      expect(attempts).toBe(3);
      expect(yield* fs.readDirectory(dir)).toEqual([]);
    }),
  );

  it.effect(
    "reclaims only stale timestamped indexes and skips active captures and recovery backups",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const scratch = makeCheckpointIndexScratch(fs, path);
        const uuid = "7ed022ac-ee09-4ca3-957b-034e349d61ca";
        const stale = "notcodex-checkpoint-index-t100-" + uuid;
        const recent = "notcodex-checkpoint-index-t7199999-" + uuid;
        const changed = "notcodex-checkpoint-index-t101-" + uuid;
        const locked = "notcodex-checkpoint-index-t102-" + uuid;
        const keep = [
          locked,
          locked + ".lock",
          "index",
          "index.lock",
          "notcodex-checkpoint-index-" + uuid,
          "notcodex-checkpoint-index-t1-user",
          recent,
        ];
        const writeOld = (target: string) =>
          fs.writeFileString(target, "save").pipe(Effect.andThen(fs.utimes(target, 1, 1)));
        yield* scratch(dir, (active) =>
          Effect.gen(function* () {
            yield* writeOld(active);
            for (const name of [...keep, stale]) yield* writeOld(path.join(dir, name));
            yield* fs.writeFileString(path.join(dir, changed), "recent");
            yield* fs.makeDirectory(path.join(dir, "notcodex-pre-rewind-copy"));
            yield* writeOld(path.join(dir, "notcodex-pre-rewind-copy", "index"));
            yield* TestClock.setTime(7200000);
            yield* scratch(dir, () => Effect.void);
            expect(yield* fs.exists(active)).toBe(true);
          }),
        );
        expect((yield* fs.readDirectory(dir)).toSorted()).toEqual(
          [...keep, changed, "notcodex-pre-rewind-copy"].toSorted(),
        );
        expect(yield* fs.readFileString(path.join(dir, "notcodex-pre-rewind-copy", "index"))).toBe(
          "save",
        );
      }),
  );
});
