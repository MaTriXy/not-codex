import type { OrchestrationThreadActivity, UserInputQuestion } from "@notcodex/contracts";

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
  // The proposed plan has its own card after publication.
  if (activity.kind === "plan.published") return undefined;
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

// An explicit empty list asks for free text. Invalid choices do not.
export function parseUserInputQuestions(
  payload: Record<string, unknown> | null,
): ReadonlyArray<UserInputQuestion> | null {
  const questions = payload?.questions;
  if (!Array.isArray(questions)) {
    return null;
  }
  const parsed = questions
    .map<UserInputQuestion | null>((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const question = entry as Record<string, unknown>;
      if (
        typeof question.id !== "string" ||
        typeof question.header !== "string" ||
        typeof question.question !== "string" ||
        question.isSecret === true ||
        !Array.isArray(question.options)
      ) {
        return null;
      }
      const options = question.options
        .map<UserInputQuestion["options"][number] | null>((option) => {
          if (!option || typeof option !== "object") return null;
          const optionRecord = option as Record<string, unknown>;
          if (
            typeof optionRecord.label !== "string" ||
            typeof optionRecord.description !== "string"
          ) {
            return null;
          }
          return {
            label: optionRecord.label,
            description: optionRecord.description,
          };
        })
        .filter((option): option is UserInputQuestion["options"][number] => option !== null);
      if (options.length === 0 && question.options.length > 0) {
        return null;
      }
      return {
        id: question.id,
        header: question.header,
        question: question.question,
        options,
        multiSelect: question.multiSelect === true,
      };
    })
    .filter((question): question is UserInputQuestion => question !== null);
  return parsed.length > 0 ? parsed : null;
}

export function userInputPlaceholder(options: readonly unknown[], surface: "mobile" | "web") {
  if (!options.length) return "Type your answer";
  return surface === "mobile"
    ? "Or type a custom answer"
    : "Type your own answer, or leave this blank to use the selected option";
}
