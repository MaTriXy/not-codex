import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderUsageLimits,
  type ProviderUsageLimitsSnapshot,
  type ProviderUsageWindow,
  WS_METHODS,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/unstable/reactivity";

import { subscribe } from "../rpc/client.ts";

const NO_LIMITS: ProviderUsageLimitsSnapshot = { providers: [] };

/**
 * Follows the usage limits of one environment across reconnects. The last snapshot stays visible
 * while the connection is down. A server without the feature clears it and gets no request.
 */
export const usageLimitsChanges = subscribe(
  WS_METHODS.subscribeProviderUsageLimits,
  {},
  {
    prepareStream: (stream, _input, session) =>
      Stream.unwrap(
        session.initialConfig.pipe(
          Effect.option,
          Effect.map((config) => {
            // The session is closing, so keep the last snapshot for the next one.
            if (Option.isNone(config)) return Stream.empty;
            return config.value.environment.capabilities.providerUsageLimits === true
              ? stream
              : Stream.succeed(NO_LIMITS);
          }),
        ),
      ),
  },
);

export function usageLimitsForInstance(
  snapshot: ProviderUsageLimitsSnapshot | null,
  instanceId: ProviderInstanceId,
): ProviderUsageLimits | null {
  return snapshot?.providers.find((provider) => provider.instanceId === instanceId) ?? null;
}

/**
 * One atom per instance. Each snapshot is decoded into new objects, so an instance keeps its last
 * value while its own limits are equal. A report from another account then renders nothing here.
 */
export function createUsageLimitsAtomFamily<E>(
  snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<ProviderUsageLimitsSnapshot, E>>,
) {
  // One flat key. Families hold their members weakly, so a family inside a family could be
  // collected while its atom is on screen, and the next render would subscribe again from empty.
  const family = Atom.family((key: string) => {
    const [environment, instance] = JSON.parse(key) as [string, string];
    const environmentId = EnvironmentId.make(environment);
    const instanceId = ProviderInstanceId.make(instance);
    return Atom.make((get): ProviderUsageLimits | null => {
      const next = usageLimitsForInstance(
        Option.getOrNull(AsyncResult.value(get(snapshotAtom(environmentId)))),
        instanceId,
      );
      const previous = Option.getOrNull(get.self<ProviderUsageLimits | null>());
      return Equal.equals(previous, next) ? previous : next;
    }).pipe(Atom.withLabel(`environment-data:server:usage-limits:${key}`));
  });
  return (environmentId: EnvironmentId, instanceId: ProviderInstanceId) =>
    family(JSON.stringify([environmentId, instanceId]));
}

export type UsageLimitTone = "normal" | "warning" | "critical";

const WARNING_PERCENT = 80;
const CRITICAL_PERCENT = 95;

export interface UsageLimitView {
  readonly id: string;
  readonly label: string;
  /** For tight spaces, such as "5h". Null for limits without a common short name. */
  readonly shortLabel: string | null;
  /** Null after the reset, because the old percentage no longer applies. */
  readonly usedPercent: number | null;
  readonly usedText: string;
  readonly tone: UsageLimitTone;
  /** Says in words what the tone shows in color. */
  readonly warning: string | null;
  readonly resetText: string | null;
}

export interface UsageLimitsView {
  readonly limits: ReadonlyArray<UsageLimitView>;
  /** The current limit closest to its end. Null when every reading is out of date. */
  readonly headline: UsageLimitView | null;
  readonly tone: UsageLimitTone;
  /** Everything a screen reader needs without opening the details. */
  readonly description: string;
  /** When the next reading goes out of date. Render again then. */
  readonly nextResetAtMs: number | null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Such as "3d 4h", "2h 10m" or "5m". Never reads "0m" while time is left. */
export function formatTimeLeft(ms: number): string {
  const days = Math.floor(ms / DAY_MS);
  const hours = Math.floor((ms % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${Math.max(1, minutes)}m`;
}

/** Rounds down, so a limit reads as 100% only when it is used up. */
const wholePercent = (usedPercent: number) => Math.floor(usedPercent);

function toneFor(usedPercent: number): UsageLimitTone {
  if (usedPercent >= CRITICAL_PERCENT) return "critical";
  if (usedPercent >= WARNING_PERCENT) return "warning";
  return "normal";
}

function warningFor(usedPercent: number): string | null {
  if (usedPercent >= 100) return "Limit reached";
  return usedPercent >= WARNING_PERCENT ? "Near the limit" : null;
}

/** Without a reported reset time, a reading is still certain to end one window length later. */
function readingEndsAtMs(window: ProviderUsageWindow): number | null {
  if (window.resetsAt !== undefined) return Date.parse(window.resetsAt);
  if (window.windowDurationMins === undefined) return null;
  return Date.parse(window.observedAt) + window.windowDurationMins * MINUTE_MS;
}

const SHORT_LABELS: Readonly<Record<string, string>> = { session: "5h", weekly: "Week" };

function viewWindow(window: ProviderUsageWindow, nowMs: number): UsageLimitView {
  const base = {
    id: window.id,
    label: window.label,
    shortLabel: SHORT_LABELS[window.id] ?? null,
  };
  const endsAtMs = readingEndsAtMs(window);
  if (endsAtMs !== null && endsAtMs <= nowMs) {
    return {
      ...base,
      usedPercent: null,
      usedText: "Reset",
      tone: "normal",
      warning: null,
      resetText: "New usage shows after the next reply",
    };
  }
  return {
    ...base,
    usedPercent: window.usedPercent,
    usedText: `${wholePercent(window.usedPercent)}% used`,
    tone: toneFor(window.usedPercent),
    warning: warningFor(window.usedPercent),
    resetText:
      window.resetsAt === undefined
        ? null
        : `Resets in ${formatTimeLeft(Date.parse(window.resetsAt) - nowMs)}`,
  };
}

const describe = (view: UsageLimitView) =>
  [`${view.label}: ${view.usedText}`, view.warning, view.resetText]
    .filter((part) => part !== null)
    .join(", ");

/** Returns null when there is nothing to show. */
export function viewUsageLimits(
  usage: ProviderUsageLimits | null,
  nowMs: number,
): UsageLimitsView | null {
  if (usage === null || usage.windows.length === 0) return null;
  const limits = usage.windows.map((window) => viewWindow(window, nowMs));
  let headline: UsageLimitView | null = null;
  for (const limit of limits) {
    if (limit.usedPercent === null) continue;
    if (headline === null || limit.usedPercent > (headline.usedPercent ?? 0)) headline = limit;
  }
  const upcoming = usage.windows
    .map(readingEndsAtMs)
    .filter((endsAtMs): endsAtMs is number => endsAtMs !== null && endsAtMs > nowMs);
  return {
    limits,
    headline,
    tone: headline?.tone ?? "normal",
    description: `Usage limits. ${limits.map(describe).join(". ")}.`,
    nextResetAtMs: upcoming.length > 0 ? Math.min(...upcoming) : null,
  };
}
