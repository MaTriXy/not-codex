import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { persistedPiEntry, stagePiFork } from "./PiSessionFile.ts";

it.effect(
  "stages only the selected Pi history, including large entries, and cleans up the temporary copy",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const sessionFile = path.join(dir, "parent.jsonl");
      const point = { sessionFile, sessionId: "parent", messageId: "selected" };
      const prefix =
        '{"type":"session","id":"parent"}\n{"type":"message","id":"selected","text":"' +
        "🙂".repeat(100000) +
        '"}\n';
      const source = prefix + '{"type":"message","id":"later"}\n';
      yield* fs.writeFileString(sessionFile, source);
      expect(yield* persistedPiEntry(fs, sessionFile)).toBe("later");
      const staged = yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* stagePiFork(fs, path, point);
          if (!file) throw new Error("Expected a staged session");
          expect(yield* fs.readFileString(file)).toBe(prefix);
          return file;
        }),
      );
      expect(yield* fs.exists(staged)).toBe(false);
      expect(yield* fs.readFileString(sessionFile)).toBe(source);
      expect(yield* stagePiFork(fs, path, { ...point, sessionId: "other" })).toBeUndefined();
      expect(yield* stagePiFork(fs, path, { ...point, messageId: "unknown" })).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
