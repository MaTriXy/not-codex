import { resolveSnoozeTimes, type SnoozeTime } from "@notcodex/client-runtime/state/thread-snooze";
export { snoozeWakeLabel } from "@notcodex/client-runtime/state/thread-snooze";
import type { TimestampFormat } from "@notcodex/contracts/settings";
import { formatShortTimestamp, parseTimestampDate } from "../timestampFormat";

export interface SnoozePreset extends SnoozeTime {
  readonly whenLabel: string;
}
const DAY_MS = 86400000;
function timeOfDayLabel(date: Date, timestampFormat: TimestampFormat): string {
  return formatShortTimestamp(date.toISOString(), timestampFormat);
}

export function resolveSnoozePresets(
  now: Date,
  timestampFormat: TimestampFormat = "locale",
): ReadonlyArray<SnoozePreset> {
  return resolveSnoozeTimes(now).map((preset) => {
    const wake = new Date(preset.snoozedUntil);
    const time = timeOfDayLabel(wake, timestampFormat);
    return {
      ...preset,
      whenLabel:
        preset.id === "next-week"
          ? `${wake.toLocaleDateString(undefined, { weekday: "short" })} ${time}`
          : time,
    };
  });
}

/**
 * Human wake time for menus and toasts: "tomorrow 9:00", "Mon 9:00",
 * "17:30" (today).
 */
export function snoozeWakeDescription(
  snoozedUntil: string,
  now: Date,
  timestampFormat: TimestampFormat = "locale",
): string {
  const wake = parseTimestampDate(snoozedUntil);
  if (wake === null) return "";
  const time = timeOfDayLabel(wake, timestampFormat);
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const dayDelta = Math.floor((wake.getTime() - startOfToday.getTime()) / DAY_MS);
  if (dayDelta === 0) return time;
  if (dayDelta === 1) return `tomorrow ${time}`;
  const weekday = wake.toLocaleDateString(undefined, { weekday: "short" });
  if (dayDelta < 7) return `${weekday} ${time}`;
  const date = wake.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${date}, ${time}`;
}
