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
