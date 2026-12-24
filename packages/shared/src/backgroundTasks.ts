import type {
  BackgroundTaskRef,
  BackgroundTaskWait,
  DelegatedTaskSummary,
  LinkedTaskSummary,
  OrchestrationThreadShell,
} from "@notcodex/contracts";

/** User action takes priority when multiple commands are awaited. */
export function backgroundWait(
  tasks: readonly BackgroundTaskRef[] | null | undefined,
): BackgroundTaskWait | null {
  let wait: BackgroundTaskWait | null = null;
  for (const task of tasks ?? []) {
    if (task.wait === "input") return "input";
    if (task.wait) wait = task.wait;
  }
  return wait;
}

/** An active turn and a failed session keep their own status. */
export function needsBackgroundInput(
  thread: Pick<OrchestrationThreadShell, "session" | "backgroundTasks"> & {
    readonly delegatedActivity?: BackgroundTaskWait;
  },
): boolean {
  const status = thread.session?.status;
  return (
    status !== "running" &&
    status !== "starting" &&
    status !== "error" &&
    (thread.delegatedActivity === "input" || backgroundWait(thread.backgroundTasks) === "input")
  );
}

export const STOPPABLE_TASK_STATUSES: readonly string[] = [
  "preparing",
  "queued",
  "starting",
  "running",
];

/** Interrupt only the original launch. Background work belongs to its provider. */
export function canStopDelegatedTask(task: DelegatedTaskSummary | LinkedTaskSummary): boolean {
  return (
    !("stopping" in task && task.stopping) &&
    !task.archived &&
    !task.background &&
    STOPPABLE_TASK_STATUSES.includes(task.status)
  );
}

export function isLiveDelegatedTask(task: DelegatedTaskSummary | LinkedTaskSummary): boolean {
  return (
    task.background ||
    ["preparing", "queued", "starting", "running", "waiting"].includes(task.status)
  );
}
