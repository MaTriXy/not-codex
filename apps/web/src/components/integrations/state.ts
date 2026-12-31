import { createIntegrationEnvironmentAtoms } from "@notcodex/client-runtime/integrations/runs";

import { connectionAtomRuntime } from "../../connection/runtime";

export const integrationEnvironment = createIntegrationEnvironmentAtoms(connectionAtomRuntime);
