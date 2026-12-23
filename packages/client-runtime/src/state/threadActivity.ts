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

// Show a named MCP call while its arguments stream, using the ordinary
// update path so the eventual result replaces it by turn and tool ID.
export function workLogActivity(
  activity: OrchestrationThreadActivity,
): OrchestrationThreadActivity | undefined {
  // Worktree preparation has a single live label. Keep failures in history.
  if (
    activity.tone !== "error" &&
    (activity.kind === "setup-script.requested" || activity.kind === "setup-script.started")
  )
    return undefined;
  if (activity.kind !== "tool.started") return activity;
  const payload = activity.payload;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("itemType" in payload) ||
    payload.itemType !== "mcp_tool_call" ||
    !("toolCallId" in payload) ||
    typeof payload.toolCallId !== "string" ||
    !payload.toolCallId.trim() ||
    !("status" in payload) ||
    payload.status !== "inProgress"
  )
    return undefined;
  const summary = activity.summary.replace(/ started$/u, "");
  if (!summary || summary === "MCP tool call") return undefined;
  return { ...activity, kind: "tool.updated", summary };
}
