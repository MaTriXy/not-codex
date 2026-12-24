import { ORCHESTRATION_WS_METHODS } from "@notcodex/contracts";
import { Atom } from "effect/unstable/reactivity";

import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export function createOrchestrationEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    turnDiff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:turn-diff",
      tag: ORCHESTRATION_WS_METHODS.getTurnDiff,
    }),
    delegatedTasks: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:orchestration:delegated-tasks",
      tag: ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks,
      idleTtlMs: 0,
    }),
    runHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:run-history",
      tag: ORCHESTRATION_WS_METHODS.getRunHistory,
      staleTimeMs: 0,
    }),
    stopSubagent: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:orchestration:stop-subagent",
      tag: ORCHESTRATION_WS_METHODS.stopSubagent,
    }),
    workflowScript: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:workflow-script",
      tag: ORCHESTRATION_WS_METHODS.getWorkflowScript,
      // Scripts are immutable per run: cache generously.
      staleTimeMs: 300_000,
      idleTtlMs: 300_000,
    }),
    fullThreadDiff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:full-thread-diff",
      tag: ORCHESTRATION_WS_METHODS.getFullThreadDiff,
    }),
    archivedShellSnapshot: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:archived-shell-snapshot",
      tag: ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot,
    }),
  };
}
