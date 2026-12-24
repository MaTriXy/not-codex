/**
 * ThreadBackgroundLivenessService - in-memory per-thread background liveness
 * for the sidebar status pill.
 *
 * The turn can settle while native background work runs on (subagent fleets,
 * workflow runs, Monitor watch loops); the shell previously showed nothing.
 * Ingestion records task lifecycle transitions and the shell query reads the
 * derived state at mapping time — no persistence, no migration. After a
 * server restart the registry is empty until new task events arrive, which
 * matches reality: orphaned background work is not live.
 *
 * "monitoring" is reserved for watch loops (monitor tasks and background
 * shells) when they are the ONLY live work; any agent work presents as
 * "working".
 *
 * @module ThreadBackgroundLivenessService
 */
import {
  type BackgroundTaskRef,
  type BackgroundTaskWait,
  type EventId,
  classifyTaskAgentKind,
  INERT_TASK_TYPES,
  MONITOR_TASK_TYPES,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export type ThreadBackgroundLiveness = "working" | "monitoring" | null;

interface ThreadLivenessState {
  readonly working: Set<string>;
  readonly tasks: Map<string, BackgroundTaskRef>;
  readonly inputs: Map<string, { id: EventId; at: string }>;
  readonly watches: Set<string>;
  readonly monitors: Set<string>;
}

// Classification sets are the shared contracts copies (MONITOR_TASK_TYPES:
// watch loops — monitor tasks plus background shells, which in practice are
// PR babysitting/log tails since pacing sleeps complete inside the turn;
// INERT_TASK_TYPES: plan-mode bookkeeping) so this registry, ingestion's
// agentKind stamp, and the client fold can never drift apart.

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "stopped",
  "cancelled",
  "interrupted",
]);

export class ThreadBackgroundLivenessService extends Context.Service<
  ThreadBackgroundLivenessService,
  {
    /**
     * Feed one task lifecycle transition. taskType may be absent on
     * synthesized rows (workflow members, Codex children) — those count as
     * agents. agentId marks a task launched from inside a subagent: its
     * internal shells are covered by the owning agent's liveness, but a
     * NESTED AGENT (agentId + agent-flavored taskType) still counts — it
     * can outlive its parent and must keep the thread Working.
     */
    readonly recordTaskLiveness: (input: {
      readonly threadId: string;
      readonly taskId: string;
      readonly activityId?: EventId;
      readonly markedAt?: string;
      readonly wait?: BackgroundTaskWait | null | undefined;
      readonly createdAt?: string;
      readonly taskType: string | undefined;
      readonly status: string | undefined;
      readonly kind: "started" | "progress" | "updated" | "completed";
      readonly agentId?: string | undefined;
    }) => void;

    readonly getInputRequest: (threadId: string) => { id: EventId; at: string } | null;
    readonly getBackgroundTasks: (threadId: string) => ReadonlyArray<BackgroundTaskRef> | null;

    /** A monitor wake must not announce completion for each output line. */
    readonly hasMonitor: (threadId: string) => boolean;

    /** Session death orphans all of a thread's background work. */
    readonly clearThreadLiveness: (threadId: string) => void;

    readonly liveThreadIds: () => readonly string[];
    /**
     * Two-state vocabulary by design: any live agent or MCP job is "working";
     * "monitoring" only when watch loops are the ONLY live work.
     */
    readonly getThreadBackgroundLiveness: (threadId: string) => ThreadBackgroundLiveness;
  }
>()("notcodex/orchestration/ThreadBackgroundLiveness/ThreadBackgroundLivenessService") {}

export function make(): ThreadBackgroundLivenessService["Service"] {
  const stateByThreadId = new Map<string, ThreadLivenessState>();

  const stateFor = (threadId: string): ThreadLivenessState => {
    const existing = stateByThreadId.get(threadId);
    if (existing) {
      return existing;
    }
    const created: ThreadLivenessState = {
      working: new Set(),
      watches: new Set(),
      monitors: new Set(),
      tasks: new Map(),
      inputs: new Map(),
    };
    stateByThreadId.set(threadId, created);
    return created;
  };

  // Classification is per-transition, not sticky: a task first seen without
  // a taskType may later reveal itself as a shell, become inert, or turn out
  // to be agent-owned. Every path drops any prior entry for the taskId so a
  // stale bucket assignment can't pin the thread's status (review finding).
  const drop = (threadId: string, taskId: string) => {
    const state = stateByThreadId.get(threadId);
    if (!state) {
      return;
    }
    state.watches.delete(taskId);
    state.tasks.delete(taskId);
    state.inputs.delete(taskId);
    state.working.delete(taskId);
    state.monitors.delete(taskId);
    if (state.working.size === 0 && state.monitors.size === 0) {
      stateByThreadId.delete(threadId);
    }
  };

  return {
    liveThreadIds: () => [...stateByThreadId.keys()],
    recordTaskLiveness: (input) => {
      const taskType = input.taskType;
      if (taskType !== undefined && INERT_TASK_TYPES.has(taskType)) {
        drop(input.threadId, input.taskId);
        return;
      }
      // A subagent's internal non-agent work (its own shells/monitors) is
      // covered by the owning agent's liveness. Nested agents fall through:
      // they can outlive their parent (review finding).
      if (input.agentId !== undefined && classifyTaskAgentKind(input) === "background") {
        drop(input.threadId, input.taskId);
        return;
      }

      // Idle counts as not-live: a resting (resumable) Codex child isn't
      // doing anything, and an all-idle fleet must not pin Working.
      const terminal =
        input.kind === "completed" ||
        input.status === "idle" ||
        (input.status !== undefined && TERMINAL_STATUSES.has(input.status));
      if (terminal) {
        drop(input.threadId, input.taskId);
        return;
      }

      // Status-free progress and metadata updates are not restarts. A delayed
      // row after idle must not put the task back in the live set (#7128).
      if ((input.kind === "progress" || input.kind === "updated") && input.status === undefined) {
        const existing = stateByThreadId.get(input.threadId);
        const stillLive =
          existing !== undefined &&
          (existing.working.has(input.taskId) || existing.monitors.has(input.taskId));
        if (!stillLive) {
          return;
        }
      }

      const state = stateFor(input.threadId);
      if (taskType === "monitor" || taskType === "monitor_mcp") state.watches.add(input.taskId);
      else if (taskType !== undefined) state.watches.delete(input.taskId);
      state.working.delete(input.taskId);
      state.monitors.delete(input.taskId);
      if (taskType === "local_bash" || taskType === "mcp_task") {
        if (input.activityId && input.createdAt && !state.tasks.has(input.taskId)) {
          state.tasks.set(input.taskId, {
            taskId: input.taskId,
            taskType,
            startedAt: input.createdAt,
            activityId: input.activityId,
          });
        }
        const task = state.tasks.get(input.taskId);
        if (task && input.wait !== undefined) {
          if (input.wait === "input") {
            state.inputs.set(input.taskId, {
              id: input.activityId ?? task.activityId,
              at: input.markedAt ?? input.createdAt ?? task.startedAt,
            });
          } else state.inputs.delete(input.taskId);
          const { wait: _previous, ...ref } = task;
          state.tasks.set(input.taskId, input.wait ? { ...ref, wait: input.wait } : ref);
        }
      } else {
        state.inputs.delete(input.taskId);
        state.tasks.delete(input.taskId);
      }
      const bucket =
        taskType !== undefined &&
        MONITOR_TASK_TYPES.has(taskType) &&
        !state.tasks.get(input.taskId)?.wait
          ? state.monitors
          : state.working;
      bucket.add(input.taskId);
    },

    getInputRequest: (threadId) => {
      const state = stateByThreadId.get(threadId);
      if (!state) return null;
      let latest: { id: EventId; at: string } | null = null;
      for (const mark of state.inputs.values()) {
        if (!latest || mark.at > latest.at || (mark.at === latest.at && mark.id > latest.id))
          latest = mark;
      }
      return latest;
    },
    getBackgroundTasks: (threadId) => {
      const tasks = stateByThreadId.get(threadId)?.tasks;
      return tasks?.size ? Array.from(tasks.values()) : null;
    },
    clearThreadLiveness: (threadId) => {
      stateByThreadId.delete(threadId);
    },

    hasMonitor: (id) => (stateByThreadId.get(id)?.watches.size ?? 0) > 0,
    getThreadBackgroundLiveness: (threadId) => {
      const state = stateByThreadId.get(threadId);
      if (!state) {
        return null;
      }
      if (state.working.size > 0) {
        return "working";
      }
      if (state.monitors.size > 0) {
        return "monitoring";
      }
      return null;
    },
  };
}

export const layer = Layer.effect(ThreadBackgroundLivenessService, Effect.sync(make));
