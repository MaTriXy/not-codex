import { parseCliArgs, tokenizeCliArgs } from "@notcodex/shared/cliArgs";
import { fromLenientJson } from "@notcodex/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { expandHomePath } from "../../pathExpansion.ts";

const decodeSettings = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);

export const readClaudeLaunchArgs = Effect.fn("Claude.readLaunchArgs")(function* (input: {
  launchArgs: string;
  cwd: string | undefined;
  fileSystem: FileSystem.FileSystem;
  path: Path.Path;
}) {
  const { launchArgs, cwd, fileSystem, path } = input;
  if (!launchArgs.includes("--settings"))
    return { extraArgs: parseCliArgs(launchArgs).flags, settings: undefined, machineWide: false };
  const tokens = tokenizeCliArgs(launchArgs);
  const end = tokens.indexOf("--");
  const { settings, ...extraArgs } = parseCliArgs(end === -1 ? tokens : tokens.slice(0, end)).flags;
  if (settings === undefined) return { extraArgs, settings: undefined, machineWide: false };

  // Retain the unquoted compact JSON accepted by the old whitespace parser.
  // Quoted inline JSON and paths with spaces need the tokenized value.
  const compact = end === -1 ? parseCliArgs(launchArgs).flags.settings : undefined;
  const value = (compact?.startsWith('{"') && compact.endsWith("}") ? compact : settings)?.trim();
  if (!value) return yield* Effect.fail("invalid-settings" as const);
  const source = value.startsWith("{")
    ? Effect.succeed(value)
    : fileSystem.readFileString(path.resolve(cwd ?? ".", expandHomePath(value)));
  const parsed = yield* source.pipe(
    Effect.flatMap(decodeSettings),
    // Never propagate raw JSON, a filename or parse details into diagnostics.
    Effect.mapError(() => "invalid-settings" as const),
  );
  return {
    extraArgs,
    settings: parsed,
    machineWide: value.startsWith("{") || path.isAbsolute(expandHomePath(value)),
  };
});
