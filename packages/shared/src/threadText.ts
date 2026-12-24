import type { OrchestrationThreadActivity } from "@notcodex/contracts";

// Provider task progress already exposes a summary and a matching detail.
// Usage, tool data and other activity shapes always keep their own events.
export function progressText(activity: OrchestrationThreadActivity) {
  const payload = activity.payload;
  if (activity.kind === "plan.draft" || activity.kind === "reasoning.summary") {
    if (
      !payload ||
      typeof payload !== "object" ||
      !("detail" in payload) ||
      typeof payload.detail !== "string" ||
      Object.keys(payload).length !== 1
    )
      return null;
    return { text: payload.detail, payload };
  }
  if (activity.kind !== "task.progress") return null;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("summary" in payload) ||
    !("detail" in payload) ||
    typeof payload.summary !== "string" ||
    payload.summary !== payload.detail
  )
    return null;
  return { text: payload.summary, payload };
}
