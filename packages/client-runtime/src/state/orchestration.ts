import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import {
  ORCHESTRATION_WS_METHODS,
  THREAD_SEARCH_QUERY_MAX_LENGTH,
  type OrchestrationThreadSearchMatch,
  type EnvironmentId,
  type ThreadId,
  type LinkedTaskOutput,
  type LinkedTaskOutputEvent,
  type LinkedTaskOutputInput,
  type TaskRelationship,
} from "@notcodex/contracts";
import * as Stream from "effect/Stream";
import { Atom } from "effect/unstable/reactivity";

import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export function applyLinkedTaskOutput(
  previous: LinkedTaskOutput | null | undefined,
  event: LinkedTaskOutputEvent,
): LinkedTaskOutput | null | undefined {
  switch (event.kind) {
    case "snapshot":
      return event;
    case "reconnecting":
      return undefined;
    case "unavailable":
      return null;
    case "append":
      if (
        !previous ||
        previous.text.length !== event.offset ||
        previous.text.length + event.text.length > 32000
      )
        return null;
      return {
        ...previous,
        status: event.status,
        truncated: event.truncated,
        text: previous.text + event.text,
      };
  }
}

export function linkedOutputTarget(
  threadId: ThreadId,
  agent: {
    readonly id: string;
    readonly delegatedEnvironmentId?: EnvironmentId;
    readonly delegatedThreadId?: ThreadId;
    readonly archived?: boolean;
  },
): LinkedTaskOutputInput | null {
  if (!agent.delegatedEnvironmentId || !agent.delegatedThreadId || agent.archived) return null;
  return {
    threadId,
    environmentId: agent.delegatedEnvironmentId,
    childThreadId: agent.delegatedThreadId,
    taskId: agent.id,
  };
}

export function linkedOutputText(output: LinkedTaskOutput | null | undefined) {
  if (output === undefined) return "Loading task output…";
  if (output === null)
    return "Task output is unavailable. Check the link and task access, or connect to the other server.";
  if (output.text) return output.text;
  return ["starting", "preparing", "queued", "running", "waiting"].includes(output.status)
    ? "Waiting for a reply…"
    : "This task has no text reply.";
}

export function createOrchestrationEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const searchThreads = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:orchestration:thread-search",
    tag: ORCHESTRATION_WS_METHODS.searchThreads,
    staleTimeMs: 0,
    idleTtlMs: 0,
  });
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
    linkedTaskOutput: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:orchestration:linked-task-output",
      tag: ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput,
      idleTtlMs: 0,
      transform: (stream) =>
        stream.pipe(
          Stream.mapAccum(
            () => null as LinkedTaskOutput | null | undefined,
            (previous, event) => {
              const next = applyLinkedTaskOutput(previous, event);
              return [next, [next]] as const;
            },
          ),
        ),
    }),
    delegatedTasks: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:orchestration:delegated-tasks",
      tag: ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks,
      idleTtlMs: 0,
    }),
    searchMessages: (
      presentations: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>,
      text: string,
      scope?: EnvironmentId | null,
    ) =>
      Atom.make((get) => {
        const query = text.trim().slice(0, THREAD_SEARCH_QUERY_MAX_LENGTH).trim();
        const hits = new Map<string, OrchestrationThreadSearchMatch>();
        if (query.length < 2) return hits;
        for (const [environmentId, env] of get(presentations)) {
          if (
            (scope && scope !== environmentId) ||
            env.connection.phase !== "connected" ||
            !env.serverConfig?.environment.capabilities.threadSearch
          )
            continue;
          const result = get(searchThreads({ environmentId, input: { query } }));
          if (result._tag !== "Success") continue;
          for (const match of result.value.matches)
            hits.set(scopedThreadKey(scopeThreadRef(environmentId, match.threadId)), match);
        }
        return hits;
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
