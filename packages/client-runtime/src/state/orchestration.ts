import type { EnvironmentPresentation } from "../connection/presentation.ts";
import {
  ORCHESTRATION_WS_METHODS,
  type EnvironmentId,
  type TaskRelationship,
} from "@notcodex/contracts";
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
  const relationships = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:orchestration:task-relationships",
    tag: ORCHESTRATION_WS_METHODS.subscribeTaskRelationships,
    idleTtlMs: 0,
  });
  return {
    turnDiff: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:orchestration:turn-diff",
      tag: ORCHESTRATION_WS_METHODS.getTurnDiff,
    }),
    relationshipsFor: (
      presentationAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentPresentation | null>,
    ) =>
      Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get): readonly TaskRelationship[] => {
          const env = get(presentationAtom(environmentId));
          if (
            env?.connection.phase !== "connected" ||
            !env.serverConfig?.environment.capabilities.taskRelationships
          )
            return [];
          const result = get(relationships({ environmentId, input: {} }));
          return result._tag === "Success" ? result.value : [];
        }),
      ),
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
