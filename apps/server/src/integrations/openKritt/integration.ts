// Reserved for OpenKritt. `connectors.ts` already reads these three exports. A null connector is not listed.
import { OpenKrittRpcGroup } from "@notcodex/contracts/integrations/openKritt";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { IntegrationConnector } from "../IntegrationConnector.ts";

export const layer = Layer.empty;

export const layerRpc = OpenKrittRpcGroup.toLayer({});

export const connector: Effect.Effect<IntegrationConnector | null> = Effect.succeed(null);
