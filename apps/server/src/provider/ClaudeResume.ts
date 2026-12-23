import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";

export interface ClaudeResumeOptions {
  readonly resumeSessionAt?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const userAbort = "[Request interrupted by user]";
const toolAbort = "[Request interrupted by user for tool use]";

// Follow Claude Code's reply-on-resume behavior. Ignore only trailing abort
// markers and their rejected tool results. Leave the stored transcript intact.
export function claudeResumeOptions(
  messages: ReadonlyArray<
    Pick<SessionMessage, "type" | "message" | "uuid"> & { isQueuedCommand?: boolean }
  >,
): ClaudeResumeOptions | undefined {
  let end = messages.length;
  let interruptedTool = false;
  while (end > 0) {
    const row = messages[end - 1]!;
    if (row.type !== "user" || !isObject(row.message)) break;
    const content = row.message.content;
    const blocks: unknown[] =
      typeof content === "string"
        ? [{ type: "text", text: content }]
        : Array.isArray(content)
          ? content
          : [];
    if (!blocks.length) break;
    if (
      blocks.every(
        (b) => isObject(b) && b.type === "text" && (b.text === userAbort || b.text === toolAbort),
      )
    ) {
      interruptedTool ||= blocks.some((b) => isObject(b) && b.text === toolAbort);
    } else if (
      !(
        interruptedTool &&
        blocks.every(
          (b) =>
            isObject(b) &&
            b.type === "tool_result" &&
            b.is_error === true &&
            typeof b.content === "string" &&
            b.content.startsWith("The user doesn't want to proceed with this tool use."),
        )
      )
    )
      break;
    end--;
  }
  // Queued steers are attachments, not valid SDK resume points.
  if (end < messages.length) {
    while (end && messages[end - 1]!.isQueuedCommand) end--;
  }
  const last = messages[end - 1];
  if (!last || !last.uuid || !messages.some((m, i) => i < end && m.type === "user"))
    return undefined;
  return end < messages.length ? { resumeSessionAt: last.uuid } : {};
}
