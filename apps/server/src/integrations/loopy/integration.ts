import { LOOPY_WS_METHODS, LoopyRpcGroup } from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";

import type { IntegrationConnector } from "../IntegrationConnector.ts";
import * as authoring from "./authoring.ts";
import * as LoopyRuns from "./LoopyRuns.ts";

export const layer = LoopyRuns.layer;

export const layerRpc = LoopyRpcGroup.toLayer(
  Effect.gen(function* () {
    const runs = yield* LoopyRuns.LoopyRuns;
    return {
      [LOOPY_WS_METHODS.guide]: () => Effect.succeed(authoring.guide),
      [LOOPY_WS_METHODS.new]: (input) => authoring.newSpec(input),
      [LOOPY_WS_METHODS.infer]: (input) => authoring.infer(input),
      [LOOPY_WS_METHODS.verify]: ({ yaml }) =>
        authoring.check(yaml).pipe(Effect.map(({ result }) => result)),
      [LOOPY_WS_METHODS.run]: (input) => runs.launch(input).pipe(Effect.map((run) => ({ run }))),
    };
  }),
);

export const connector: Effect.Effect<IntegrationConnector, never, LoopyRuns.LoopyRuns> =
  LoopyRuns.LoopyRuns.pipe(
    Effect.map(({ detail, cancel, resume, retry, forget }) => ({
      id: "monkey-d-loopy",
      describe: Effect.succeed({
        id: "monkey-d-loopy",
        state: "ready",
        version: authoring.LOOPY_ENGINE_VERSION,
        detail: null,
      }),
      detail,
      cancel,
      resume,
      retry,
      forget,
    })),
  );
