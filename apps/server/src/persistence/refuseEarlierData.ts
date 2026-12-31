import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as CliError from "effect/cli/CliError";

/**
 * The earlier Not Codex app also wrote `state.sqlite`, with other migrations under the same numbers,
 * and settings and secrets under the same names. Importing it copies a part, or breaks the copy.
 */
export const refuseEarlierData = Effect.fn("refuseEarlierData")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (name: string) =>
    fs.exists(path.join(stateDir, name)).pipe(Effect.orElseSucceed(() => false));
  if ((yield* exists("statev2.sqlite")) || !(yield* exists("state.sqlite"))) return;
  return yield* new CliError.UserError({
    cause: [
      `The folder ${stateDir} holds the data of an earlier Not Codex app. This version cannot read that data and did not change it.`,
      `To start with an empty app, quit Not Codex, rename the folder (for example to ${path.basename(stateDir)}-old) and start again.`,
      "To keep the earlier app working in the same place, set NOT_CODEX_HOME to another folder for this version.",
    ].join("\n"),
  });
});
