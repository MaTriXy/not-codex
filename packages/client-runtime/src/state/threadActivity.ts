import type { OrchestrationThreadActivity } from "@notcodex/contracts";

// The Claude adapter emits this suffix for SDK messages without a user-facing preview.
export function isNoContentRuntimeWarning(
  activity: Pick<OrchestrationThreadActivity, "kind" | "summary">,
): boolean {
  return (
    activity.kind === "runtime.warning" &&
    activity.summary.endsWith("(no displayable text content)")
  );
}

// Keep delivery warnings visible when the client folds a turn's work.
// The stored activity still identifies the affected turn.
export function workLogTurnId(activity: Pick<OrchestrationThreadActivity, "kind" | "turnId">) {
  return activity.kind === "provider.turn.steer.unconfirmed" ? null : activity.turnId;
}
