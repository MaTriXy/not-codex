import { LOOPY_WS_METHODS, LoopyRpcGroup } from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { IntegrationConnector } from "../IntegrationConnector.ts";
import * as authoring from "./authoring.ts";
import * as LoopyAuthoring from "./LoopyAuthoring.ts";
import * as LoopyRuns from "./LoopyRuns.ts";

export const layer = LoopyRuns.layer.pipe(Layer.provideMerge(LoopyAuthoring.layer));

export const layerRpc = LoopyRpcGroup.toLayer(
  Effect.gen(function* () {
    const runs = yield* LoopyRuns.LoopyRuns;
    const { check, infer } = yield* LoopyAuthoring.LoopyAuthoring;
    return {
      [LOOPY_WS_METHODS.guide]: () => Effect.succeed(authoring.guide),
      [LOOPY_WS_METHODS.new]: (input) => authoring.newSpec(input),
      [LOOPY_WS_METHODS.infer]: (input) => infer(input),
      [LOOPY_WS_METHODS.verify]: (input) => check(input),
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
        version: authoring.guide.engineVersion,
        detail: null,
      }),
      detail,
      cancel,
      resume,
      retry,
      forget,
    })),
  );
