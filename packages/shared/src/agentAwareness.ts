import { backgroundWait } from "./backgroundTasks.ts";
import type {
  EnvironmentId,
  OrchestrationProjectShell,
  OrchestrationV2RunStatus,
  OrchestrationThreadShell,
  ThreadId,
} from "@notcodex/contracts";

export type AgentAwarenessPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "stale";

export interface AgentAwarenessState {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly phase: AgentAwarenessPhase;
  readonly headline: string;
  readonly detail?: string;
  readonly modelTitle: string;
  readonly updatedAt: string;
  readonly deepLink: string;
}

// Server-only context. Neither the assignment nor the remote identifiers
// belong in a notification or a public thread snapshot.
export interface AgentAwarenessRun {
  readonly runId?: string;
  readonly completedAt?: string | null;
  readonly status: OrchestrationV2RunStatus;
  readonly delegated: boolean;
  readonly stopRequested: boolean;
  readonly monitoring: boolean;
}

export interface AgentAwarenessChildWait {
  readonly phase: "waiting_for_approval" | "waiting_for_input";
  readonly updatedAt: string;
  readonly threadId: ThreadId;
}

export interface ProjectThreadAwarenessInput {
  readonly childWait?: AgentAwarenessChildWait | null;
  readonly run?: AgentAwarenessRun | null;
  readonly environmentId: EnvironmentId;
  readonly project: Pick<OrchestrationProjectShell, "title">;
  readonly thread: Pick<
    OrchestrationThreadShell,
    | "id"
    | "title"
    | "modelSelection"
    | "session"
    | "latestTurn"
    | "updatedAt"
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "backgroundTasks"
  > &
    Partial<
      Pick<
        OrchestrationThreadShell,
        "settledOverride" | "archivedAt" | "snoozedAt" | "snoozedUntil"
      >
    >;
}

export function buildAgentAwarenessDeepLink(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): string {
  return `/threads/${encodeURIComponent(input.environmentId)}/${encodeURIComponent(input.threadId)}`;
}

export function projectThreadAwareness(
  input: ProjectThreadAwarenessInput,
): AgentAwarenessState | null {
  const { environmentId, project, thread } = input;
  const own = threadRequestPhase(thread);
  const child = own ? null : input.childWait;
  const phase = own ?? child?.phase ?? resolveThreadAwarenessPhase(thread, input.run);
  if (!phase || thread.archivedAt) return null;
  // Compare to completion time. A delayed publish may run after the snooze expires.
  const completedAt = input.run?.completedAt ?? thread.latestTurn?.completedAt;
  if (
    phase === "completed" &&
    completedAt &&
    thread.snoozedUntil &&
    (!thread.snoozedAt || Date.parse(completedAt) >= Date.parse(thread.snoozedAt)) &&
    Date.parse(completedAt) < Date.parse(thread.snoozedUntil)
  )
    return null;
  // Side chats report their own results. A delegated result is already
  // delivered through its parent. Approvals still open on the child.
  if (
    (phase === "completed" || phase === "failed") &&
    (input.run?.delegated || thread.settledOverride === "settled")
  ) {
    return null;
  }

  const detail = detailForPhase(phase, thread);
  return {
    environmentId,
    threadId: thread.id,
    projectTitle: project.title,
    threadTitle: thread.title,
    phase,
    headline: headlineForPhase(phase),
    ...(detail === undefined ? {} : { detail }),
    modelTitle: thread.modelSelection.model,
    updatedAt: child?.updatedAt ?? thread.updatedAt,
    deepLink: buildAgentAwarenessDeepLink({
      environmentId,
      threadId: child?.threadId ?? thread.id,
    }),
  };
}

export function threadRequestPhase(
  thread: Pick<
    ProjectThreadAwarenessInput["thread"],
    "hasPendingApprovals" | "hasPendingUserInput" | "backgroundTasks"
  >,
): AgentAwarenessChildWait["phase"] | null {
  if (thread.hasPendingApprovals) return "waiting_for_approval";
  if (thread.hasPendingUserInput || backgroundWait(thread.backgroundTasks) === "input")
    return "waiting_for_input";
  return null;
}

function resolveThreadAwarenessPhase(
  thread: ProjectThreadAwarenessInput["thread"],
  run: AgentAwarenessRun | null | undefined,
): AgentAwarenessPhase | null {
  const wait = backgroundWait(thread.backgroundTasks);
  if (run?.status === "failed") return "failed";
  if (
    run?.stopRequested ||
    run?.status === "interrupted" ||
    run?.status === "cancelled" ||
    run?.status === "rolled_back"
  )
    return null;
  if (run?.status === "running" || run?.status === "waiting") return "running";
  if (run?.status === "starting" || run?.status === "preparing") return "starting";
  if (run?.status === "completed") {
    if (wait === "working") return "running";
    if (run.monitoring) return thread.settledOverride === "settled" ? null : "running";
    return "completed";
  }
  if (thread.session?.status === "error" || thread.latestTurn?.state === "error") {
    return "failed";
  }
  if (thread.session?.status === "starting") {
    return "starting";
  }
  if (thread.session?.status === "running" || thread.latestTurn?.state === "running") {
    return "running";
  }
  if (wait === "working") return "running";
  if (thread.latestTurn?.state === "completed") {
    return "completed";
  }
  // A turn that finished can still read as "interrupted" here: session
  // teardown settles still-running turns by session status, and that write
  // can race the turn.completed one. completedAt survives the race — a turn
  // that has a completion timestamp finished, whatever the state column says.
  // Without this, quick finish-then-teardown threads resolve to null
  // persistently and get tombstoned instead of published as completed.
  if (thread.latestTurn?.state === "interrupted" && thread.latestTurn.completedAt !== null) {
    return "completed";
  }
  // Threads whose turns never produce a checkpoint (no code changes) have no
  // materialized latestTurn in the shell at all, and the session-set
  // projection clears latest_turn_id the moment the session settles. The
  // session status is then the only surviving completion signal: a live
  // session at "ready"/"idle" with nothing pending and nothing running means
  // the agent finished and is waiting for the next prompt — Done.
  if (thread.session?.status === "ready" || thread.session?.status === "idle") {
    return "completed";
  }
  return null;
}

function headlineForPhase(phase: AgentAwarenessPhase): string {
  switch (phase) {
    case "starting":
      return "Starting agent";
    case "running":
      return "Agent is working";
    case "waiting_for_approval":
      return "Approval needed";
    case "waiting_for_input":
      return "Waiting for input";
    case "completed":
      return "Agent finished";
    case "failed":
      return "Agent failed";
    case "stale":
      return "Update delayed";
  }
}

function detailForPhase(
  phase: AgentAwarenessPhase,
  thread: ProjectThreadAwarenessInput["thread"],
): string | undefined {
  if (phase === "failed") {
    return thread.session?.lastError ?? undefined;
  }
  if (phase === "completed") {
    return "Review the completed task.";
  }
  if (phase === "running" && thread.session?.providerName) {
    return `${thread.session.providerName} is active.`;
  }
  return undefined;
}
