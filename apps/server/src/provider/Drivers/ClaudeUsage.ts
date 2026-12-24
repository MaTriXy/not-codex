import type { ThreadTokenUsageSnapshot } from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";

export function finiteNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

function finitePositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

function claudeUsageInputTokens(usage: Record<string, unknown>): number {
  return (
    (finiteNonNegativeInteger(usage.input_tokens) ?? 0) +
    (finiteNonNegativeInteger(usage.cache_creation_input_tokens) ?? 0) +
    (finiteNonNegativeInteger(usage.cache_read_input_tokens) ?? 0)
  );
}

function claudeUsageOutputTokens(usage: Record<string, unknown>): number {
  return finiteNonNegativeInteger(usage.output_tokens) ?? 0;
}

function lastClaudeUsageIteration(
  value: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const iterations = Array.isArray(value.iterations) ? value.iterations : [];
  // Advisors have their own context. Legacy SDKs emitted untyped passes.
  const isPass = (iteration: unknown): iteration is Record<string, unknown> =>
    iteration !== null && typeof iteration === "object" && !Array.isArray(iteration);
  return (
    iterations.findLast(
      (entry): entry is Record<string, unknown> => isPass(entry) && entry.type === "message",
    ) ??
    iterations.findLast(
      (entry): entry is Record<string, unknown> => isPass(entry) && entry.type === undefined,
    )
  );
}

export function claudeTotalProcessedTokens(value: unknown): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const usage = value as Record<string, unknown>;
  const explicitTotal = finiteNonNegativeInteger(usage.total_tokens);
  if (explicitTotal !== undefined && explicitTotal > 0) {
    return explicitTotal;
  }

  const total = claudeUsageInputTokens(usage) + claudeUsageOutputTokens(usage);
  return total > 0 ? total : undefined;
}

function makeClaudeTokenUsageSnapshot(input: {
  readonly activeTokens: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly contextWindow?: number;
  readonly totalProcessedTokens?: number;
  readonly lastUsedTokens?: number;
  readonly cachedInputTokens?: number | undefined;
}): ThreadTokenUsageSnapshot | undefined {
  const activeTokens = finiteNonNegativeInteger(input.activeTokens);
  if (activeTokens === undefined || activeTokens <= 0) {
    return undefined;
  }

  const maxTokens = finitePositiveInteger(input.contextWindow);
  const usedTokens = maxTokens !== undefined ? Math.min(activeTokens, maxTokens) : activeTokens;
  const lastUsedTokens =
    finiteNonNegativeInteger(input.lastUsedTokens) ??
    (maxTokens !== undefined ? Math.min(activeTokens, maxTokens) : activeTokens);
  const totalProcessedTokens = finiteNonNegativeInteger(input.totalProcessedTokens);
  const inputTokens = finiteNonNegativeInteger(input.inputTokens);
  const outputTokens = finiteNonNegativeInteger(input.outputTokens);

  return {
    usedTokens,
    lastUsedTokens,
    ...(totalProcessedTokens !== undefined && totalProcessedTokens > usedTokens
      ? { totalProcessedTokens }
      : {}),
    ...(inputTokens !== undefined && inputTokens > 0 ? { inputTokens } : {}),
    ...(outputTokens !== undefined && outputTokens > 0 ? { outputTokens } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(input.cachedInputTokens !== undefined
      ? { cachedInputTokens: input.cachedInputTokens }
      : {}),
  };
}

export function normalizeClaudeActiveTokenUsage(
  value: unknown,
  contextWindow?: number,
  totalProcessedTokens?: number,
  requestedAt?: DateTime.Utc,
): ThreadTokenUsageSnapshot | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const usage = value as Record<string, unknown>;
  const activeUsage = lastClaudeUsageIteration(usage) ?? usage;
  const inputTokens = claudeUsageInputTokens(activeUsage);
  const outputTokens = claudeUsageOutputTokens(activeUsage);
  const activeTokens = claudeTotalProcessedTokens(activeUsage) ?? inputTokens + outputTokens;
  if (activeTokens <= 0) {
    return undefined;
  }

  const snapshot = makeClaudeTokenUsageSnapshot({
    activeTokens,
    inputTokens,
    cachedInputTokens: finiteNonNegativeInteger(activeUsage.cache_read_input_tokens),
    outputTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(totalProcessedTokens !== undefined ? { totalProcessedTokens } : {}),
  });
  return snapshot ? { ...snapshot, ...cacheTiming(usage, requestedAt) } : undefined;
}

export function compactBoundaryTokenUsageSnapshot(
  message: Record<string, unknown>,
  contextWindow?: number,
  totalProcessedTokens?: number,
): ThreadTokenUsageSnapshot | undefined {
  const metadata = message.compact_metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return undefined;
  }

  const compactMetadata = metadata as Record<string, unknown>;
  const postTokens = finiteNonNegativeInteger(compactMetadata.post_tokens);
  if (postTokens === undefined || postTokens <= 0) {
    return undefined;
  }

  const preTokens = finiteNonNegativeInteger(compactMetadata.pre_tokens);
  return makeClaudeTokenUsageSnapshot({
    activeTokens: postTokens,
    ...(preTokens !== undefined ? { lastUsedTokens: preTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(totalProcessedTokens !== undefined ? { totalProcessedTokens } : {}),
  });
}

export function normalizeClaudeTaskProgressTokenUsage(
  value: unknown,
  context: {
    lastKnownTokenUsage: ThreadTokenUsageSnapshot | undefined;
    lastKnownContextWindow: number | undefined;
    lastKnownTotalProcessedTokens: number | undefined;
  },
): ThreadTokenUsageSnapshot | undefined {
  const totalTokens = claudeTotalProcessedTokens(value);
  if (totalTokens === undefined || totalTokens <= 0) {
    return undefined;
  }

  const lastUsedTokens = context.lastKnownTokenUsage?.usedTokens;
  const activeTokens =
    lastUsedTokens !== undefined ? Math.max(totalTokens, lastUsedTokens) : totalTokens;
  if (lastUsedTokens !== undefined && activeTokens === lastUsedTokens) {
    return undefined;
  }

  const usage = value as Record<string, unknown>;
  const snapshot = makeClaudeTokenUsageSnapshot({
    activeTokens,
    ...(context.lastKnownContextWindow !== undefined
      ? { contextWindow: context.lastKnownContextWindow }
      : {}),
    totalProcessedTokens: Math.max(
      totalTokens,
      context.lastKnownTotalProcessedTokens ?? totalTokens,
    ),
  });
  if (!snapshot) {
    return undefined;
  }

  const toolUses = finiteNonNegativeInteger(usage.tool_uses);
  const durationMs = finiteNonNegativeInteger(usage.duration_ms);
  return {
    ...snapshot,
    ...(toolUses !== undefined ? { toolUses } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

type Usage = Record<string, unknown>;
function record(value: unknown): Usage | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Usage)
    : undefined;
}

function cacheTiming(usage: Usage, requestedAt: DateTime.Utc | undefined) {
  const creation = record(usage.cache_creation);
  const lifetime = finitePositiveInteger(creation?.ephemeral_1h_input_tokens)
    ? 3600000
    : finitePositiveInteger(creation?.ephemeral_5m_input_tokens)
      ? 300000
      : undefined;
  if (!lifetime) return {};
  return {
    promptCacheTtlMs: lifetime,
    ...(requestedAt
      ? {
          promptCacheExpiresAt: DateTime.formatIso(
            DateTime.add(requestedAt, { milliseconds: lifetime }),
          ),
        }
      : {}),
  };
}

export function hasActiveClaudeUsage(value: unknown) {
  const usage = record(value);
  return (
    !!usage &&
    (lastClaudeUsageIteration(usage) !== undefined ||
      claudeUsageInputTokens(usage) + claudeUsageOutputTokens(usage) > 0)
  );
}

// Deltas carry cumulative counters. Preserve omitted fields, including the
// cache breakdown from message_start. Do not add across requests.
function mergeCounts(previous: Usage, delta: Usage): Usage {
  const merged = { ...previous };
  for (const key of [
    "input_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
    "output_tokens",
  ]) {
    const count = finiteNonNegativeInteger(delta[key]);
    if (count !== undefined) merged[key] = count;
  }
  if (Array.isArray(delta.iterations) && delta.iterations.length)
    merged.iterations = delta.iterations;
  if (record(delta.cache_creation)) merged.cache_creation = delta.cache_creation;
  return merged;
}

// One tracker per foreground or provider-initiated turn. An older snapshot
// can arrive after the stream has moved on or Claude has compacted.
export function makeClaudeUsageTracker() {
  const seen = new Set<string>();
  type Measurement = { id: string | undefined; counts: Usage; requestedAt?: DateTime.Utc };
  let active: Measurement | undefined;
  let latest: Measurement | undefined;
  let compacted = false;
  function measure(
    current: Measurement,
    contextWindow: number | undefined,
    total: number | undefined,
  ) {
    const reading = normalizeClaudeActiveTokenUsage(
      current.counts,
      contextWindow,
      total,
      current.requestedAt,
    );
    if (!reading?.inputTokens) return;
    latest = current;
    compacted = false;
    return reading;
  }
  return {
    get compacted() {
      return compacted;
    },
    compact() {
      active = latest = undefined;
      compacted = true;
    },
    start(
      id: string | undefined,
      value: unknown,
      requestedAt: DateTime.Utc,
      max: number | undefined,
      total: number | undefined,
    ) {
      if (id) seen.add(id);
      active = { id, counts: mergeCounts({}, record(value) ?? {}), requestedAt };
      return measure(active, max, total);
    },
    delta(value: unknown, max: number | undefined, total: number | undefined) {
      const data = record(value);
      if (!data || (!active && compacted)) return;
      const counts = mergeCounts(active?.counts ?? {}, data);
      if (Object.keys(counts).every((key) => counts[key] === active?.counts[key])) return;
      active = active ? { ...active, counts } : { id: undefined, counts };
      return measure(active, max, total);
    },
    snapshot(
      id: string | undefined,
      value: unknown,
      max: number | undefined,
      total: number | undefined,
    ) {
      const data = record(value);
      if (!data) return;
      if (active && id && active.id === id) {
        if (claudeUsageInputTokens(active.counts) > 0 || !claudeUsageInputTokens(data)) return;
        const counts = mergeCounts(active.counts, data);
        counts.output_tokens = Math.max(
          claudeUsageOutputTokens(active.counts),
          claudeUsageOutputTokens(data),
        );
        active = { ...active, counts };
      } else {
        if (id && seen.has(id)) return;
        if (id) seen.add(id);
        active = { id, counts: data };
      }
      return measure(active, max, total);
    },
    final(max: number | undefined, total: number | undefined) {
      return latest
        ? normalizeClaudeActiveTokenUsage(latest.counts, max, total, latest.requestedAt)
        : undefined;
    },
  };
}
