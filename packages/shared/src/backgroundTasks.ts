import type {
  BackgroundTaskRef,
  BackgroundTaskWait,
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
  thread: Pick<OrchestrationThreadShell, "session" | "backgroundTasks">,
): boolean {
  const status = thread.session?.status;
  return (
    status !== "running" &&
    status !== "starting" &&
    status !== "error" &&
    backgroundWait(thread.backgroundTasks) === "input"
  );
}
