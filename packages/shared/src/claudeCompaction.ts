import type { ModelSelection, OrchestrationThread, TurnId } from "@notcodex/contracts";
import { modelSelectionsEqual } from "./model.ts";

/**
 * Copy for Claude's resume compaction dialog, shared by the server adapter
 * (which asks the question) and the web client (which recognizes the
 * question and its "never" answer in resolved user-input activities to
 * mirror the dismissal). Both sides must agree on these strings, so they
 * live here: reword the question or the answer label in this file only.
 */
export const CLAUDE_RESUME_COMPACTION_NEVER_ANSWER = "Don't ask again";

export function formatClaudeResumeCompactionQuestion(input: {
  readonly ageMinutes: number;
  readonly estimatedTokens: number;
}): string {
  const ageLabel =
    input.ageMinutes >= 60
      ? `${Math.floor(input.ageMinutes / 60)}h ${input.ageMinutes % 60}m`
      : `${input.ageMinutes}m`;
  return `This session is ${ageLabel} old and uses ${input.estimatedTokens.toLocaleString("en-US")} tokens. Compact it before continuing?`;
}

const CLAUDE_RESUME_COMPACTION_QUESTION_PATTERN =
  /^This session is (?:\d+h \d+m|\d+m) old and uses \d{1,3}(?:,\d{3})* tokens\. Compact it before continuing\?$/u;

export function isClaudeResumeCompactionQuestion(question: string): boolean {
  return CLAUDE_RESUME_COMPACTION_QUESTION_PATTERN.test(question);
}

// Keep the older 70-minute threshold for sessions without provider timing.
export const COMPACTION_SUGGESTION_MIN_TOKENS = 100_000;
interface ResumeCompactionInput {
  readonly provider: string | null | undefined;
  readonly usedTokens: number | null | undefined;
  readonly updatedAt: string | null | undefined;
  readonly promptCacheTtlMs?: number | null | undefined;
}
export function resumeCompactionAvailableAtMs(input: ResumeCompactionInput): number | null {
  if (
    input.provider !== "claudeAgent" ||
    !Number.isFinite(input.usedTokens) ||
    (input.usedTokens ?? 0) < COMPACTION_SUGGESTION_MIN_TOKENS
  )
    return null;
  const lifetime = input.promptCacheTtlMs;
  const delay = lifetime && lifetime > 0 && Number.isFinite(lifetime) ? lifetime : 70 * 60_000;
  const updatedAt = Date.parse(input.updatedAt ?? "");
  return Number.isFinite(updatedAt) ? updatedAt + delay : null;
}

export function shouldOfferResumeCompaction(
  input: ResumeCompactionInput & { readonly now: string },
): boolean {
  const deadline = resumeCompactionAvailableAtMs(input);
  return deadline !== null && Date.parse(input.now) >= deadline;
}

export function hasDismissedResumeCompaction(
  activities: ReadonlyArray<{ readonly kind: string; readonly payload: unknown }>,
): boolean {
  return activities.some((activity) => {
    if (activity.kind !== "user-input.resolved") return false;
    const payload = activity.payload;
    if (!payload || typeof payload !== "object") return false;
    const answers = (payload as { readonly answers?: unknown }).answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return false;

    return Object.entries(answers).some(
      ([question, answer]) =>
        isClaudeResumeCompactionQuestion(question) &&
        answer === CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
    );
  });
}

// Bind a compact-and-send request to the exact conversation shown by the client.
export function canCompactBeforeSend(
  thread: Pick<
    OrchestrationThread,
    "session" | "latestTurn" | "modelSelection" | "providerSwitchTarget"
  >,
  selection: ModelSelection | undefined,
  turnId: TurnId,
  text: string,
): boolean {
  const session = thread.session;
  return (
    !text.trimStart().startsWith("/") &&
    !thread.providerSwitchTarget &&
    thread.latestTurn?.state === "completed" &&
    thread.latestTurn.turnId === turnId &&
    session?.providerName === "claudeAgent" &&
    session.providerInstanceId === thread.modelSelection.instanceId &&
    !session.activeTurnId &&
    ["idle", "ready", "stopped"].includes(session.status) &&
    !!selection &&
    modelSelectionsEqual(selection, thread.modelSelection)
  );
}
