import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import {
  ORCHESTRATION_WS_METHODS,
  LINKED_HISTORY_TEXT_LIMIT,
  THREAD_SEARCH_QUERY_MAX_LENGTH,
  type OrchestrationThreadSearchMatch,
  type EnvironmentId,
  type ThreadId,
  type LinkedHistoryPage,
  type LinkedHistoryCursor,
  type LinkedHistoryItem,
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
    case "history":
    case "history-current":
    case "history-append":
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
        kind: "snapshot",
        ...(event.historyEnabled ? { historyEnabled: true } : {}),
        status: event.status,
        truncated: event.truncated,
        text: previous.text + event.text,
      };
  }
}

type LinkedView = LinkedHistoryPage | LinkedTaskOutput | null | undefined;

export function applyLinkedView(previous: LinkedView, event: LinkedTaskOutputEvent): LinkedView {
  if (event.kind === "history") {
    if (event.items.reduce((n, item) => n + item.text.length, 0) > LINKED_HISTORY_TEXT_LIMIT)
      return null;
    return event;
  }
  const page = previous?.kind === "history" ? previous : null;
  if (event.kind === "history-current") return page?.hash === event.hash ? page : null;
  if (event.kind === "history-append") {
    if (!page || page.hash !== event.previous) return null;
    const index = page.items.findIndex((item) => item.id === event.id);
    if (
      index < 0 ||
      page.items.reduce((n, item) => n + item.text.length, event.text.length) >
        LINKED_HISTORY_TEXT_LIMIT
    )
      return null;
    const items = [...page.items];
    const item = items[index]!;
    items[index] = { ...item, text: item.text + event.text, streaming: event.streaming };
    return { ...page, hash: event.hash, items };
  }
  return applyLinkedTaskOutput(previous?.kind === "history" ? null : previous, event);
}

export function linkedViewStep(previous: LinkedView, event: LinkedTaskOutputEvent) {
  const next = applyLinkedView(previous, event);
  // Keep one page only inside this subscription during transport recovery.
  // Never display it until the owner rechecks access and verifies its hash.
  return [
    event.kind === "reconnecting" && previous?.kind === "history" ? previous : next,
    [next],
  ] as const;
}

export function linkedHistoryLabel(item: LinkedHistoryItem) {
  const role = { user: "User", assistant: "Assistant", activity: "Activity", plan: "Plan" }[
    item.role
  ];
  return role + (item.continued ? " · Continued" : "") + (item.streaming ? " · Writing" : "");
}

export function linkedViewModel(output: LinkedView, cursors: readonly LinkedHistoryCursor[]) {
  const actions: { label: string; cursors: readonly LinkedHistoryCursor[] }[] = [];
  const page = output?.kind === "history" ? output : null;
  const reply = output?.kind === "history" ? null : output;
  if (cursors.length) {
    actions.push({ label: "Task reply", cursors: [] });
    if (page?.older) actions.push({ label: "Older", cursors: [...cursors, page.older] });
    if (cursors.length > 1) actions.push({ label: "Newer", cursors: cursors.slice(0, -1) });
  } else if (reply?.historyEnabled) {
    actions.push({ label: "Thread history", cursors: [{}] });
  }
  return {
    actions,
    items: page?.items ?? [],
    status: cursors.length ? "History" : reply?.status,
    truncated: !cursors.length && reply?.truncated,
    text: !cursors.length
      ? linkedOutputText(reply)
      : !output
        ? output === null
          ? "History is unavailable. Check the link and sharing settings."
          : "Loading history…"
        : !page
          ? "History is unavailable."
          : page.items.length
            ? null
            : "No messages on this page.",
  };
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
      transform: (stream) => stream.pipe(Stream.mapAccum(() => null as LinkedView, linkedViewStep)),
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
