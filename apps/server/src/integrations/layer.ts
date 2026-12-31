import * as Layer from "effect/Layer";

import * as AgentRuns from "./AgentRuns.ts";
import { layerConnectors } from "./connectors.ts";
import * as IntegrationRunStore from "./IntegrationRunStore.ts";
import * as Integrations from "./Integrations.ts";
import * as IntegrationSecrets from "./IntegrationSecrets.ts";
import * as WorkspaceReads from "./WorkspaceReads.ts";

/** All integration services. `server.ts` provides it once, so that runs outlive a connection. */
export const layer = Integrations.layer.pipe(
  Layer.provideMerge(layerConnectors),
  Layer.provideMerge(
    Layer.mergeAll(
      AgentRuns.layer,
      WorkspaceReads.layer,
      IntegrationRunStore.layer,
      IntegrationSecrets.layer,
    ),
  ),
);
