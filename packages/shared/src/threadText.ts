import type { OrchestrationThreadActivity } from "@notcodex/contracts";

// Provider task progress already exposes a summary and a matching detail.
// Usage, tool data and other activity shapes always keep their own events.
export function progressText(activity: OrchestrationThreadActivity) {
  if (activity.kind !== "task.progress") return null;
  const payload = activity.payload;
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
