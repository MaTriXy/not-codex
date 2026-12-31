import { describe, expect, it } from "vite-plus/test";

import { COMPARED_FROM } from "./wrappedEveryone.ts";
import { buildWrappedReport } from "./wrappedReport.ts";

const DAY_MS = 86_400_000;

describe("Wrapped without usage data of others", () => {
  it("keeps the person's own numbers and gives them no place", () => {
    const from = Date.parse(COMPARED_FROM);
    // Night prompts from a phone since January, 300 on one day, 40 agents at once and high spend.
    const old = Array.from(
      { length: 30 },
      (_, day) => Date.parse("2026-01-02T01:00Z") + day * DAY_MS,
    );
    const recent = Array.from({ length: 300 }, (_, i) => from + DAY_MS + 3_600_000 + i * 10_000);
    const at = [...old, ...recent];
    const report = buildWrappedReport(
      [
        {
          threads: at.map((_, i) => `thread-${i}`),
          models: [{ name: "Opus 5.5", family: "claude" }],
          prompts: at.map((time, t) => ({ t, at: time, f: "claude", m: 0, phone: 1 })),
          settled: [],
          turns: Array.from({ length: 40 }, (_, t) => [t, from + DAY_MS, from + 3 * DAY_MS]),
          tasks: [],
          spend: {
            since: from,
            items: [{ t: 0, m: 0, d: "claudeAgent", usd: 60_000 }],
            byDay: [[0, from, 60_000]],
          },
        },
      ],
      "UTC",
    );
    expect(report.prompts).toBe(330);
    expect(report.peakAgents).toBe(40);
    expect(report.spend?.totalUsd).toBe(60_000);
    expect(report.rankings).toEqual([]);
    expect(report.spend).not.toHaveProperty("topPercent");
    expect(report).not.toHaveProperty("startedBeforePercent");
  });
});
