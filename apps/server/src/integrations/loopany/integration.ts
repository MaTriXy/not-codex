// Reserved for LoopAny. `connectors.ts` already reads these three exports. A null connector is not listed.
import { LoopAnyRpcGroup } from "@notcodex/contracts/integrations/loopany";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { IntegrationConnector } from "../IntegrationConnector.ts";

export const layer = Layer.empty;

export const layerRpc = LoopAnyRpcGroup.toLayer({});

export const connector: Effect.Effect<IntegrationConnector | null> = Effect.succeed(null);
