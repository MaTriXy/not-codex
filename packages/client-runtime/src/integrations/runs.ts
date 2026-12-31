import { INTEGRATIONS_WS_METHODS } from "@notcodex/contracts/integrations/rpc";
import { isFinishedIntegrationRun } from "@notcodex/contracts/integrations/runs";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

/** The integrations of each environment and their runs. Each integration has a file of its own. */
export function createIntegrationEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:integrations:list",
      tag: INTEGRATIONS_WS_METHODS.list,
      staleTimeMs: 5_000,
    }),
    runs: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:integrations:runs",
      tag: INTEGRATIONS_WS_METHODS.listRuns,
      staleTimeMs: 1_000,
      refreshIntervalMs: 5_000,
    }),
    run: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:integrations:run",
      tag: INTEGRATIONS_WS_METHODS.getRun,
      staleTimeMs: 1_000,
      refreshIntervalMs: 2_000,
      isFinal: ({ run }) => isFinishedIntegrationRun(run),
    }),
    cancelRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:integrations:run:cancel",
      tag: INTEGRATIONS_WS_METHODS.cancelRun,
    }),
    resumeRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:integrations:run:resume",
      tag: INTEGRATIONS_WS_METHODS.resumeRun,
    }),
    retryRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:integrations:run:retry",
      tag: INTEGRATIONS_WS_METHODS.retryRun,
    }),
  };
}
