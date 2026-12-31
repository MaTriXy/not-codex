import {
  hasDismissedResumeCompaction,
  resumeCompactionAvailableAtMs,
} from "@notcodex/shared/claudeCompaction";
import type { OrchestrationThreadActivity, ThreadTokenUsageSnapshot } from "@notcodex/contracts";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

type NullableContextWindowUsage = {
  readonly [Key in keyof ThreadTokenUsageSnapshot]: undefined extends ThreadTokenUsageSnapshot[Key]
    ? Exclude<ThreadTokenUsageSnapshot[Key], undefined> | null
    : ThreadTokenUsageSnapshot[Key];
};

export type ContextWindowSnapshot = NullableContextWindowUsage & {
  /** Tokens that fit before the agent compacts, or the model limit when it does not say. */
  readonly effectiveMaxTokens: number | null;
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly updatedAt: string;
};

/**
 * The limit that ends the current context: the automatic compaction point when
 * the provider reports one below the model limit, otherwise the model limit.
 */
export function effectiveContextLimit(usage: {
  readonly maxTokens: number | null;
  readonly autoCompactThreshold: number | null;
}): number | null {
  const limits = [usage.maxTokens, usage.autoCompactThreshold].filter(
    (limit): limit is number => limit !== null && limit > 0,
  );
  return limits.length > 0 ? Math.min(...limits) : null;
}

/** Map a provider driver kind to a user-facing display name. */
export function formatProviderDisplayName(provider: string | null | undefined): string {
  if (!provider) return "This agent";
  switch (provider) {
    case "claudeAgent":
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "cursor":
      return "Cursor";
    case "opencode":
      return "OpenCode";
    case "pi":
      return "Pi";
    default: {
      // Title-case unknown driver kinds so they read reasonably.
      const trimmed = provider.replace(/Agent$/i, "").trim();
      if (trimmed.length === 0) return provider;
      return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    }
  }
}

export function deriveLatestContextWindowSnapshot(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ContextWindowSnapshot | null {
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (activity?.kind === "context.fresh-session" || activity?.kind === "context.handoff")
      return null;
    if (!activity || activity.kind !== "context-window.updated") {
      continue;
    }

    const payload = asRecord(activity.payload);
    const usedTokens = asFiniteNumber(payload?.usedTokens);
    if (usedTokens === null || usedTokens < 0) {
      continue;
    }

    const maxTokens = asFiniteNumber(payload?.maxTokens);
    const autoCompactThreshold = asFiniteNumber(payload?.autoCompactThreshold);
    const effectiveMaxTokens = effectiveContextLimit({ maxTokens, autoCompactThreshold });
    const usedPercentage =
      effectiveMaxTokens !== null ? Math.min(100, (usedTokens / effectiveMaxTokens) * 100) : null;
    const remainingTokens =
      effectiveMaxTokens !== null ? Math.max(0, Math.round(effectiveMaxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;

    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(payload?.totalProcessedTokens),
      maxTokens,
      effectiveMaxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      inputTokens: asFiniteNumber(payload?.inputTokens),
      cachedInputTokens: asFiniteNumber(payload?.cachedInputTokens),
      outputTokens: asFiniteNumber(payload?.outputTokens),
      reasoningOutputTokens: asFiniteNumber(payload?.reasoningOutputTokens),
      lastUsedTokens: asFiniteNumber(payload?.lastUsedTokens),
      lastInputTokens: asFiniteNumber(payload?.lastInputTokens),
      lastCachedInputTokens: asFiniteNumber(payload?.lastCachedInputTokens),
      lastOutputTokens: asFiniteNumber(payload?.lastOutputTokens),
      lastReasoningOutputTokens: asFiniteNumber(payload?.lastReasoningOutputTokens),
      toolUses: asFiniteNumber(payload?.toolUses),
      durationMs: asFiniteNumber(payload?.durationMs),
      compactsAutomatically: asBoolean(payload?.compactsAutomatically) ?? false,
      autoCompactThreshold,
      promptCacheTtlMs: asFiniteNumber(payload?.promptCacheTtlMs),
      promptCacheExpiresAt:
        typeof payload?.promptCacheExpiresAt === "string" ? payload.promptCacheExpiresAt : null,
      updatedAt: activity.createdAt,
    };
  }

  return null;
}

export function formatContextWindowTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  if (value < 10_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (value < 1_000_000) {
    return `${Math.round(value / 1_000)}k`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

/** Determine the deadline once per idle history, independent of composer keystrokes. */
export function compactBeforeSendOffer(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  lastUserText: string | undefined,
  turnId: OrchestrationThreadActivity["turnId"],
) {
  if (!turnId || !lastUserText || /^\/compact(?:\s|$)/iu.test(lastUserText.trim())) return null;
  const usage = deriveLatestContextWindowSnapshot(activities);
  if (!usage) return null;
  const deadline = resumeCompactionAvailableAtMs({ provider: "claudeAgent", ...usage });
  if (deadline === null || hasDismissedResumeCompaction(activities)) return null;
  const report = activities.findLast(
    (activity) =>
      activity.kind === "context-window.updated" || activity.kind === "context-compaction",
  );
  if (report?.kind !== "context-window.updated") return null;
  if (report?.turnId !== turnId) return null;
  return { tokens: usage.usedTokens, deadline, turnId };
}
