import * as DateTime from "effect/DateTime";

/**
 * Snooze preset resolution for the sidebar snooze menu. Pure functions so
 * the preset math (evening/tomorrow/next-week boundaries) is unit-testable
 * without a DOM.
 *
 * Presets deliberately skew short: agent-thread rhythms are hours (a CI
 * run, a teammate review, the next work session), not days.
 */
type SnoozePresetId = "hour" | "three-hours" | "evening" | "tomorrow" | "next-week";

export interface SnoozeTime {
  readonly id: SnoozePresetId;
  readonly label: string;
  /** ISO wake time. */
  readonly snoozedUntil: string;
}

const EVENING_HOUR = 18;
const MORNING_HOUR = 9;
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

function atHour(base: Date, hour: number): Date {
  const next = DateTime.toDateUtc(DateTime.makeUnsafe(base));
  next.setHours(hour, 0, 0, 0);
  return next;
}

// Calendar-day advance instead of adding DAY_MS: fixed millisecond offsets
// land on the wrong local day across DST transitions (a spring-forward day
// is 23 hours, so 23:30 + 24h skips the whole next day).
function addDays(base: Date, days: number): Date {
  const next = DateTime.toDateUtc(DateTime.makeUnsafe(base));
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * Presets for "snooze until", computed against local time. "This evening"
 * only appears while it is still meaningfully before evening; after that
 * the list starts at "Tomorrow".
 */
export function resolveSnoozeTimes(now: Date): ReadonlyArray<SnoozeTime> {
  const inAnHour = DateTime.makeUnsafe(now.getTime() + HOUR_MS);
  const inThreeHours = DateTime.makeUnsafe(now.getTime() + 3 * HOUR_MS);
  const presets: SnoozeTime[] = [
    {
      id: "hour",
      label: "In 1 hour",
      snoozedUntil: DateTime.formatIso(inAnHour),
    },
    {
      id: "three-hours",
      label: "In 3 hours",
      snoozedUntil: DateTime.formatIso(inThreeHours),
    },
  ];

  const evening = atHour(now, EVENING_HOUR);
  // Suppress the evening preset once it is within an hour (or past): it
  // would duplicate "In 1 hour" or point at the past.
  if (evening.getTime() - now.getTime() > HOUR_MS) {
    presets.push({
      id: "evening",
      label: "This evening",
      snoozedUntil: evening.toISOString(),
    });
  }

  const tomorrow = atHour(addDays(now, 1), MORNING_HOUR);
  presets.push({
    id: "tomorrow",
    label: "Tomorrow",
    snoozedUntil: tomorrow.toISOString(),
  });

  // Next Monday 9:00 (a week out when today is Monday).
  const daysUntilMonday = (1 - now.getDay() + 7) % 7 || 7;
  const nextWeek = atHour(addDays(now, daysUntilMonday), MORNING_HOUR);
  presets.push({
    id: "next-week",
    label: "Next week",
    snoozedUntil: nextWeek.toISOString(),
  });

  // Prefer the first label for a shared instant. On Sundays both
  // "Tomorrow" and "Next week" mean Monday morning.
  return presets.filter(
    (preset, index) =>
      presets.findIndex((other) => other.snoozedUntil === preset.snoozedUntil) === index,
  );
}

/**
 * Compact "wakes in" label for snoozed rows: "2h", "18h", "3d". Minutes
 * round up so a snooze never reads "0m" while still hidden.
 */
export function snoozeWakeLabel(snoozedUntil: string, now: Date): string {
  const remainingMs = Date.parse(snoozedUntil) - now.getTime();
  if (!Number.isFinite(remainingMs)) return "now";
  if (remainingMs <= 0) return "now";
  if (remainingMs < HOUR_MS) return `${Math.max(1, Math.ceil(remainingMs / 60_000))}m`;
  if (remainingMs < DAY_MS) return `${Math.ceil(remainingMs / HOUR_MS)}h`;
  return `${Math.ceil(remainingMs / DAY_MS)}d`;
}
