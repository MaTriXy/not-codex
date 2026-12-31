import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as LoopAny from "./loopany/integration.ts";
import * as Loopy from "./loopy/integration.ts";
import * as OpenKritt from "./openKritt/integration.ts";

/** Every integration this server has, in the order that the settings page shows. */
export const connectors = Effect.all([
  Loopy.connector,
  LoopAny.connector,
  OpenKritt.connector,
]).pipe(Effect.map((all) => all.filter((connector) => connector !== null)));

export const layerConnectors = Layer.mergeAll(Loopy.layer, LoopAny.layer, OpenKritt.layer);

export const layerConnectorRpcs = Layer.mergeAll(
  Loopy.layerRpc,
  LoopAny.layerRpc,
  OpenKritt.layerRpc,
);
