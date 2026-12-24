import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

const offReasons = new Map([
  ["free", "Fast mode requires a paid Claude plan."],
  ["preference", "Your organization disabled Fast mode."],
  [
    "extra_usage_disabled",
    "Fast mode requires usage credits. This account has usage credits turned off.",
  ],
  ["network_error", "Claude Code could not check Fast mode availability."],
  ["not_first_party", "This API provider does not offer Fast mode."],
  ["disabled_by_env", "CLAUDE_CODE_DISABLE_FAST_MODE is set."],
  ["model_not_allowed", "This model does not support Fast mode."],
]);

// Some CLI versions omit speed from a reply and only explain the fallback
// in a notification. No speed by itself is not evidence of a fallback.
export function makeClaudeFastModeNotices() {
  const announced = new Set<string>();
  return (requested: boolean, sessionId: string | undefined) => {
    if (!requested) {
      if (sessionId) announced.delete(sessionId);
      return undefined;
    }
    let lastSpeed: "standard" | "fast" | null | undefined;
    let refusal: string | undefined;
    return {
      refused(text: string) {
        refusal = text.trim() || undefined;
      },
      reply(id: string, usage: unknown) {
        const speed: unknown =
          usage && typeof usage === "object" ? Reflect.get(usage, "speed") : undefined;
        lastSpeed = speed === "standard" || speed === "fast" ? speed : null;
        if (lastSpeed === "fast") {
          announced.delete(id);
          refusal = undefined;
        }
      },
      finish(result: SDKResultMessage) {
        const id = result.session_id;
        if (
          lastSpeed === undefined ||
          lastSpeed === "fast" ||
          result.is_error ||
          result.origin?.kind === "task-notification" ||
          announced.has(id)
        )
          return;
        const state = result.fast_mode_state;
        const reason: unknown = Reflect.get(result, "fast_mode_disabled_reason");
        const cause =
          state === "cooldown"
            ? "Claude reached a rate limit for Fast mode."
            : state === "off" && typeof reason === "string"
              ? offReasons.get(reason)
              : undefined;
        if (
          !cause &&
          !refusal &&
          lastSpeed !== "standard" &&
          (state !== "off" || reason === "pending")
        )
          return;
        announced.add(id);
        if (announced.size > 1000) {
          const oldest = announced.values().next().value;
          if (oldest !== undefined) announced.delete(oldest);
        }
        if (!cause && refusal) return refusal;
        return (
          (cause ?? "Claude did not apply Fast mode.") + " Claude is answering at standard speed."
        );
      },
    };
  };
}
