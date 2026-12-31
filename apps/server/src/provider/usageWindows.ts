import type { ProviderDriverKind, ProviderUsageWindow } from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as EffectCodexSchema from "effect-codex-app-server/schema";

/** A limit as one provider event reports it, before the server stamps it. */
export type UsageWindowReading = Omit<ProviderUsageWindow, "observedAt">;

const HOUR_MINS = 60;
const DAY_MINS = 24 * HOUR_MINS;
const SESSION_MINS = 5 * HOUR_MINS;
const WEEK_MINS = 7 * DAY_MINS;
const MONTH_MINS = 30 * DAY_MINS;
// A stale session can report the previous window. Reset times for one window differ by seconds.
const RESET_JITTER_MS = 5 * 60_000;

/** One decimal is finer than any display, and hides float noise that would count as a change. */
const toPercent = (value: number) => Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;

function isoFromEpochSeconds(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Option.getOrUndefined(Option.map(DateTime.make(value * 1000), DateTime.formatIso));
}

// Codex has reported 299 and 10079 minutes for its 5-hour and weekly windows.
const isAbout = (mins: number, expected: number) => Math.abs(mins - expected) <= expected * 0.05;

function describeDuration(
  mins: number,
): Pick<UsageWindowReading, "id" | "kind" | "label" | "windowDurationMins"> {
  if (isAbout(mins, SESSION_MINS)) {
    return {
      id: "session",
      kind: "session",
      label: "5-hour limit",
      windowDurationMins: SESSION_MINS,
    };
  }
  if (isAbout(mins, WEEK_MINS)) {
    return { id: "weekly", kind: "weekly", label: "Weekly limit", windowDurationMins: WEEK_MINS };
  }
  // Calendar months run from 28 to 31 days.
  if (mins >= 28 * DAY_MINS && mins <= 31 * DAY_MINS) {
    return { id: "monthly", kind: "monthly", label: "Monthly limit", windowDurationMins: mins };
  }
  const label =
    mins >= DAY_MINS
      ? `${Math.round(mins / DAY_MINS)}-day limit`
      : mins >= HOUR_MINS
        ? `${Math.round(mins / HOUR_MINS)}-hour limit`
        : `${mins}-minute limit`;
  return { id: `other:${mins}`, kind: "other", label, windowDurationMins: mins };
}

const decodeCodexRateLimits = Schema.decodeUnknownOption(
  EffectCodexSchema.V2AccountRateLimitsUpdatedNotification,
);

function codexUsageWindows(payload: unknown): ReadonlyArray<UsageWindowReading> {
  const decoded = decodeCodexRateLimits(payload);
  if (Option.isNone(decoded)) return [];
  const snapshot = decoded.value.rateLimits;
  // Codex also reports separate limits for some models. Only this one covers the account.
  if (snapshot.limitId && snapshot.limitId !== "codex") return [];

  const hasMonthlyAllowance = snapshot.planType === "free" || snapshot.planType === "go";
  const windows: UsageWindowReading[] = [];
  // `primary` and `secondary` are positions, so the duration decides which limit this is.
  for (const [window, fallbackMins] of [
    [snapshot.primary, hasMonthlyAllowance ? MONTH_MINS : SESSION_MINS],
    [snapshot.secondary, WEEK_MINS],
  ] as const) {
    if (!window) continue;
    const mins = window.windowDurationMins;
    const resetsAt = isoFromEpochSeconds(window.resetsAt);
    windows.push({
      ...describeDuration(mins && mins > 0 ? mins : fallbackMins),
      usedPercent: toPercent(window.usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  if (snapshot.individualLimit) {
    const resetsAt = isoFromEpochSeconds(snapshot.individualLimit.resetsAt);
    windows.push({
      id: "individual",
      kind: "monthly",
      label: "Monthly credit limit",
      usedPercent: toPercent(100 - snapshot.individualLimit.remainingPercent),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return windows;
}

const CLAUDE_WINDOWS = {
  five_hour: {
    id: "session",
    kind: "session",
    label: "5-hour limit",
    windowDurationMins: SESSION_MINS,
  },
  seven_day: {
    id: "weekly",
    kind: "weekly",
    label: "Weekly limit",
    windowDurationMins: WEEK_MINS,
  },
  seven_day_opus: {
    id: "weekly:opus",
    kind: "weekly",
    label: "Weekly Opus limit",
    windowDurationMins: WEEK_MINS,
  },
  seven_day_sonnet: {
    id: "weekly:sonnet",
    kind: "weekly",
    label: "Weekly Sonnet limit",
    windowDurationMins: WEEK_MINS,
  },
} as const satisfies Record<string, Omit<UsageWindowReading, "usedPercent">>;

const ClaudeWindow = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  /** Fraction of the limit, normally 0 to 1. It can pass 1 when the account uses extra usage. */
  utilization: Schema.optionalKey(Schema.Finite),
  /** Unix epoch seconds. */
  resetsAt: Schema.optionalKey(Schema.Finite),
});

/**
 * The top level names only the limit that applies now, and has no percentage until a warning.
 * Newer CLIs add `unifiedWindows` with every limit. The SDK types leave that field out, so this
 * shape was taken from the events of Claude Code 2.1.358.
 */
const decodeClaudeRateLimits = Schema.decodeUnknownOption(
  Schema.Struct({
    rate_limit_info: Schema.Struct({
      ...ClaudeWindow.fields,
      rateLimitType: Schema.optionalKey(Schema.String),
      unifiedWindows: Schema.optionalKey(Schema.Unknown),
    }),
  }),
);
const decodeClaudeWindow = Schema.decodeUnknownOption(ClaudeWindow);

function claudeUsageWindows(payload: unknown): ReadonlyArray<UsageWindowReading> {
  const decoded = decodeClaudeRateLimits(payload);
  if (Option.isNone(decoded)) return [];
  const info = decoded.value.rate_limit_info;
  const perWindow: Record<string, unknown> =
    typeof info.unifiedWindows === "object" && info.unifiedWindows !== null
      ? { ...info.unifiedWindows }
      : {};

  const windows: UsageWindowReading[] = [];
  for (const [type, description] of Object.entries(CLAUDE_WINDOWS)) {
    const window = Option.getOrUndefined(
      decodeClaudeWindow(perWindow[type] ?? (info.rateLimitType === type ? info : undefined)),
    );
    if (!window) continue;
    // Claude rejects a request only at or past the limit, and can leave the percentage out then.
    const utilization = window.utilization ?? (window.status === "rejected" ? 1 : undefined);
    if (utilization === undefined) continue;
    const resetsAt = isoFromEpochSeconds(window.resetsAt);
    windows.push({
      ...description,
      usedPercent: toPercent(utilization * 100),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  return windows;
}

/** Reads the payload of an `account.rate-limits.updated` event. Unknown shapes give no windows. */
export function readUsageWindows(
  driver: ProviderDriverKind,
  payload: unknown,
): ReadonlyArray<UsageWindowReading> {
  switch (driver) {
    case "codex":
      return codexUsageWindows(payload);
    case "claudeAgent":
      return claudeUsageWindows(payload);
    default:
      return [];
  }
}

const isSameReading = (left: UsageWindowReading, right: UsageWindowReading) =>
  left.usedPercent === right.usedPercent &&
  left.resetsAt === right.resetsAt &&
  left.windowDurationMins === right.windowDurationMins;

/**
 * Sessions repeat the limits they last saw on every token count. Leave the repeats out, so an idle
 * session that wakes up cannot replace a newer reading from another session of the same account.
 */
export function newReadings(
  previous: ReadonlyArray<UsageWindowReading>,
  next: ReadonlyArray<UsageWindowReading>,
): ReadonlyArray<UsageWindowReading> {
  return next.filter((window) => {
    const before = previous.find((candidate) => candidate.id === window.id);
    return before === undefined || !isSameReading(before, window);
  });
}

const KIND_ORDER = { session: 0, weekly: 1, monthly: 2, other: 3 } as const;

/** Replaces only the windows in `readings`. Returns `previous` itself when nothing changed. */
export function mergeUsageWindows(
  previous: ReadonlyArray<ProviderUsageWindow>,
  readings: ReadonlyArray<UsageWindowReading>,
  observedAt: string,
): ReadonlyArray<ProviderUsageWindow> {
  const merged = new Map(previous.map((window) => [window.id, window]));
  const observedAtMs = Date.parse(observedAt);
  let changed = false;
  for (const reading of readings) {
    const existing = merged.get(reading.id);
    const existingResetMs = existing?.resetsAt ? Date.parse(existing.resetsAt) : null;
    const existingIsCurrent = existingResetMs !== null && existingResetMs > observedAtMs;
    if (
      existingIsCurrent &&
      reading.resetsAt !== undefined &&
      existing?.windowDurationMins === reading.windowDurationMins &&
      Date.parse(reading.resetsAt) < existingResetMs - RESET_JITTER_MS
    ) {
      continue;
    }
    const next: ProviderUsageWindow = {
      ...reading,
      // A sparse update can leave the reset time out. A time in the past belongs to an old window.
      ...(reading.resetsAt === undefined && existing?.resetsAt && existingIsCurrent
        ? { resetsAt: existing.resetsAt }
        : {}),
      observedAt,
    };
    if (existing && isSameReading(existing, next)) continue;
    merged.set(next.id, next);
    changed = true;
  }
  if (!changed) return previous;
  return [...merged.values()].toSorted(
    (left, right) =>
      KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || left.id.localeCompare(right.id),
  );
}
