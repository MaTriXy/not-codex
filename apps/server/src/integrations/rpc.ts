import {
  INTEGRATIONS_RPC_SCOPES,
  INTEGRATIONS_WS_METHODS,
  IntegrationsSharedRpcGroup,
} from "@notcodex/contracts/integrations/rpc";
import type { IntegrationRun } from "@notcodex/contracts/integrations/runs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Struct from "effect/Struct";

import { layerConnectorRpcs } from "./connectors.ts";
import * as Integrations from "./Integrations.ts";

export const INTEGRATIONS_RPC_TAGS = Struct.keys(INTEGRATIONS_RPC_SCOPES);

const layerSharedRpc = IntegrationsSharedRpcGroup.toLayer(
  Effect.gen(function* () {
    const integrations = yield* Integrations.Integrations;
    const asResult = Effect.map((run: IntegrationRun) => ({ run }));
    return {
      [INTEGRATIONS_WS_METHODS.list]: () => integrations.list,
      [INTEGRATIONS_WS_METHODS.listRuns]: (input) => integrations.listRuns(input),
      [INTEGRATIONS_WS_METHODS.getRun]: ({ id }) => integrations.getRun(id),
      [INTEGRATIONS_WS_METHODS.cancelRun]: ({ id }) => integrations.cancelRun(id).pipe(asResult),
      [INTEGRATIONS_WS_METHODS.resumeRun]: ({ id }) => integrations.resumeRun(id).pipe(asResult),
      [INTEGRATIONS_WS_METHODS.retryRun]: ({ id, requestId }) =>
        integrations.retryRun(id, requestId).pipe(asResult),
    };
  }),
);

/** Handles every integration RPC. `ws.ts` leaves `INTEGRATIONS_RPC_TAGS` out of its own handlers. */
export const layer = Layer.merge(layerSharedRpc, layerConnectorRpcs);
