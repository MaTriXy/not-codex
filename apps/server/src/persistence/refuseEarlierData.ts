import { holdsEarlierData } from "@notcodex/shared/earlierData";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as CliError from "effect/cli/CliError";

/** Stops a command before it reads or writes the data of the earlier app. */
export const refuseEarlierData = Effect.fn("refuseEarlierData")(function* (stateDir: string) {
  const path = yield* Path.Path;
  if (!holdsEarlierData(stateDir)) return;
  return yield* new CliError.UserError({
    cause: [
      `The folder ${stateDir} holds the data of an earlier Not Codex app. This version cannot read that data and did not change it.`,
      `To start with an empty app, quit Not Codex, rename the folder (for example to ${path.basename(stateDir)}-old) and start again.`,
      "To keep the earlier app working in the same place, set NOT_CODEX_HOME to another folder for this version.",
    ].join("\n"),
  });
});
