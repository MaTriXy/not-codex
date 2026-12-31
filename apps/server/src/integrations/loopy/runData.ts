// What a run needs to continue or to be tried again. It holds the inputs, so it is stored as a secret.
import { LoopyRunInput } from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as IntegrationSecrets from "../IntegrationSecrets.ts";
import { LOOPY_ENGINE_VERSION } from "./authoringWorker.ts";

const RunData = Schema.fromJsonString(
  Schema.Struct({ engineVersion: Schema.String, input: LoopyRunInput }),
);
const encode = Schema.encodeEffect(RunData);
const decode = Schema.decodeEffect(RunData);

const INTEGRATION = "monkey-d-loopy";
const nameOf = (runId: string) => `run-${runId}`;

export const make = Effect.gen(function* () {
  const secrets = yield* IntegrationSecrets.IntegrationSecrets;
  return {
    save: Effect.fn("loopy.runData.save")(function* (runId: string, input: LoopyRunInput) {
      const data = yield* encode({ engineVersion: LOOPY_ENGINE_VERSION, input });
      yield* secrets.set(INTEGRATION, nameOf(runId), data);
    }),
    /** Nothing when it is missing or damaged. */
    read: Effect.fn("loopy.runData.read")(function* (runId: string) {
      const stored = yield* secrets.get(INTEGRATION, nameOf(runId));
      return yield* Effect.fromOption(stored).pipe(Effect.flatMap(decode));
    }, Effect.option),
    remove: (runId: string) => secrets.remove(INTEGRATION, nameOf(runId)),
  };
});
