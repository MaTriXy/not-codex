import { createOpenKrittEnvironmentAtoms } from "@notcodex/client-runtime/integrations/openKritt";

import { connectionAtomRuntime } from "../../../connection/runtime";

export const openKrittEnvironment = createOpenKrittEnvironmentAtoms(connectionAtomRuntime);
