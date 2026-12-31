import { ProviderDriverKind } from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { mergeUsageWindows, newReadings, readUsageWindows } from "./usageWindows.ts";

const CODEX = ProviderDriverKind.make("codex");
const CLAUDE = ProviderDriverKind.make("claudeAgent");
// 2027-01-01T10:00:00Z and 2027-01-04T17:33:20Z.
const SESSION_RESET = 1_798_797_600;
const WEEKLY_RESET = 1_799_084_000;
const iso = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000));

const claudeEvent = (info: Record<string, unknown>) => ({
  type: "rate_limit_event",
  rate_limit_info: info,
  uuid: "event-1",
  session_id: "session-1",
});

describe("readUsageWindows", () => {
  it("reads both Codex windows by duration, not by position", () => {
    expect(
      readUsageWindows(CODEX, {
        rateLimits: {
          limitId: "codex",
          primary: { usedPercent: 13, resetsAt: WEEKLY_RESET, windowDurationMins: 10_079 },
          secondary: { usedPercent: 42, resetsAt: SESSION_RESET, windowDurationMins: 299 },
        },
      }),
    ).toEqual([
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly limit",
        usedPercent: 13,
        resetsAt: iso(WEEKLY_RESET),
        windowDurationMins: 10_080,
      },
      {
        id: "session",
        kind: "session",
        label: "5-hour limit",
        usedPercent: 42,
        resetsAt: iso(SESSION_RESET),
        windowDurationMins: 300,
      },
    ]);
  });

  it("falls back to the plan when Codex leaves the duration out", () => {
    const primary = { usedPercent: 5 };
    const kind = (planType: string) =>
      readUsageWindows(CODEX, { rateLimits: { planType, primary, secondary: null } }).map(
        (window) => window.kind,
      );
    expect(kind("plus")).toEqual(["session"]);
    expect(kind("free")).toEqual(["monthly"]);
  });

  it("names an unusual Codex window by its real length", () => {
    const [window] = readUsageWindows(CODEX, {
      rateLimits: { primary: { usedPercent: 5, windowDurationMins: 1440 } },
    });
    expect(window).toMatchObject({ kind: "other", label: "1-day limit" });
  });

  it("ignores Codex limits that cover only one model, and unknown payloads", () => {
    const primary = { usedPercent: 99, windowDurationMins: 300 };
    expect(readUsageWindows(CODEX, { rateLimits: { limitId: "codex_other", primary } })).toEqual(
      [],
    );
    for (const payload of [undefined, null, {}, { rateLimits: null }, "text"]) {
      expect(readUsageWindows(CODEX, payload)).toEqual([]);
      expect(readUsageWindows(CLAUDE, payload)).toEqual([]);
    }
    expect(readUsageWindows(ProviderDriverKind.make("grok"), { rateLimits: { primary } })).toEqual(
      [],
    );
  });

  it("reads every Claude window from the event a current CLI sends", () => {
    // Recorded from Claude Code 2.1.358 against a local test server.
    const windows = readUsageWindows(
      CLAUDE,
      claudeEvent({
        status: "allowed",
        resetsAt: SESSION_RESET,
        rateLimitType: "five_hour",
        isUsingOverage: false,
        unifiedWindows: {
          five_hour: { utilization: 0.42, resetsAt: SESSION_RESET, status: "allowed" },
          seven_day: { utilization: 0.13, resetsAt: WEEKLY_RESET, status: "allowed" },
        },
      }),
    );
    expect(windows).toMatchObject([
      { id: "session", label: "5-hour limit", usedPercent: 42, resetsAt: iso(SESSION_RESET) },
      { id: "weekly", label: "Weekly limit", usedPercent: 13, resetsAt: iso(WEEKLY_RESET) },
    ]);
  });

  it("reads the single window an older Claude CLI sends", () => {
    const read = (info: Record<string, unknown>) =>
      readUsageWindows(CLAUDE, claudeEvent({ resetsAt: WEEKLY_RESET, ...info }));
    expect(
      read({ status: "allowed_warning", rateLimitType: "seven_day_opus", utilization: 0.81 }),
    ).toMatchObject([{ id: "weekly:opus", label: "Weekly Opus limit", usedPercent: 81 }]);
    expect(read({ status: "rejected", rateLimitType: "seven_day" })).toMatchObject([
      { id: "weekly", usedPercent: 100 },
    ]);
    // No percentage was reported, so there is none to show.
    expect(read({ status: "allowed", rateLimitType: "five_hour" })).toEqual([]);
    expect(read({ status: "allowed", rateLimitType: "overage", utilization: 0.5 })).toEqual([]);
  });

  it("keeps percentages between 0 and 100", () => {
    const [window] = readUsageWindows(
      CLAUDE,
      claudeEvent({ status: "rejected", rateLimitType: "five_hour", utilization: 1.2 }),
    );
    expect(window?.usedPercent).toBe(100);
  });
});

describe("mergeUsageWindows", () => {
  const T0 = "2027-01-01T06:00:00.000Z";
  const T1 = "2027-01-01T07:00:00.000Z";
  const session = {
    id: "session",
    kind: "session" as const,
    label: "5-hour limit",
    usedPercent: 42,
    resetsAt: iso(SESSION_RESET),
    windowDurationMins: 300,
  };
  const weekly = {
    id: "weekly",
    kind: "weekly" as const,
    label: "Weekly limit",
    usedPercent: 13,
    resetsAt: iso(WEEKLY_RESET),
    windowDurationMins: 10_080,
  };
  const both = mergeUsageWindows([], [weekly, session], T0);

  it("replaces only the windows in the update", () => {
    expect(both.map((window) => window.id)).toEqual(["session", "weekly"]);
    const merged = mergeUsageWindows(both, [{ ...session, usedPercent: 50 }], T1);
    expect(merged[0]).toMatchObject({ usedPercent: 50, observedAt: T1 });
    expect(merged[1]).toBe(both[1]);
  });

  it("returns the same value when nothing changed", () => {
    expect(mergeUsageWindows(both, [session, weekly], T1)).toBe(both);
  });

  it("keeps a known reset time, but not one that has passed", () => {
    const { resetsAt: _resetsAt, ...sparse } = { ...session, usedPercent: 50 };
    expect(mergeUsageWindows(both, [sparse], T1)[0]?.resetsAt).toBe(session.resetsAt);
    expect(
      mergeUsageWindows(both, [sparse], "2027-01-01T11:00:00.000Z")[0]?.resetsAt,
    ).toBeUndefined();
  });

  it("ignores a report about an earlier window", () => {
    const older = { ...session, usedPercent: 97, resetsAt: iso(SESSION_RESET - 5 * 3600) };
    expect(mergeUsageWindows(both, [older], T1)).toBe(both);
  });
});

describe("newReadings", () => {
  it("leaves out limits the same session already reported", () => {
    const window = {
      id: "session",
      kind: "session" as const,
      label: "5-hour limit",
      usedPercent: 42,
    };
    const changed = { ...window, usedPercent: 43 };
    expect(newReadings([window], [window])).toEqual([]);
    expect(newReadings([window], [changed])).toEqual([changed]);
    expect(newReadings([], [window])).toEqual([window]);
  });
});
