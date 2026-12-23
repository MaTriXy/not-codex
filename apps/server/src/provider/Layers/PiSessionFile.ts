import type * as Path from "effect/Path";
import type { NativeForkPoint } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      id: Schema.NonEmptyString,
    }),
  ),
);

function entries(fs: FileSystem.FileSystem, file: string) {
  return fs.stream(file).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim().length > 0),
    Stream.mapEffect((line) => decodeEntry(line).pipe(Effect.map((entry) => ({ ...entry, line })))),
  );
}

// A resumed session can exceed the RPC frame limit. Only ask Pi for the
// in-memory tail after the final persisted entry.
export const persistedPiEntry = Effect.fn("persistedPiEntry")(function* (
  fs: FileSystem.FileSystem,
  file: string,
) {
  const last = yield* entries(fs, file).pipe(Stream.runLast);
  return Option.isSome(last) && last.value.type !== "session" ? last.value.id : undefined;
});

// Give Pi only the selected prefix. The CLI creates its own session and
// resolves the active branch. Never open the parent's file for writing.
export const stagePiFork = Effect.fn("stagePiFork")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  point: NativeForkPoint,
) {
  const file = point.sessionFile;
  if (!file || !path.isAbsolute(file) || !file.endsWith(".jsonl")) return;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-pi-fork-" });
  const target = path.join(dir, "source.jsonl");
  let header = false;
  let found = false;
  yield* entries(fs, file).pipe(
    Stream.takeUntil((entry) => {
      if (!header) {
        header = entry.type === "session" && entry.id === point.sessionId;
        return !header;
      }
      if (entry.type === "session") return true;
      found = entry.id === point.messageId;
      return found;
    }),
    Stream.map((entry) => entry.line + "\n"),
    Stream.encodeText,
    Stream.run(fs.sink(target)),
  );
  return found ? target : undefined;
});
