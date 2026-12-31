import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Loopy from "./loopy/integration.ts";
import * as OpenKritt from "./openKritt/integration.ts";

/** Every integration this server has, in the order that the settings page shows. */
export const connectors = Effect.all([Loopy.connector, OpenKritt.connector]);

export const layerConnectors = Layer.mergeAll(Loopy.layer, OpenKritt.layer);

export const layerConnectorRpcs = Layer.mergeAll(Loopy.layerRpc, OpenKritt.layerRpc);
