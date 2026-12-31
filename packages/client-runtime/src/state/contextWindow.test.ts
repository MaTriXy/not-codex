import { describe, expect, it } from "vite-plus/test";
import { EventId, type OrchestrationThreadActivity, TurnId } from "@notcodex/contracts";

import {
  compactBeforeSendOffer,
  deriveLatestContextWindowSnapshot,
  effectiveContextLimit,
  formatContextWindowTokens,
} from "./contextWindow.ts";

function makeActivity(id: string, kind: string, payload: unknown): OrchestrationThreadActivity {
  return {
    id: EventId.make(id),
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: TurnId.make("turn-1"),
    createdAt: "2026-03-23T00:00:00.000Z",
  };
}

describe("contextWindow", () => {
  it("keeps cache timing on its own usage report", () => {
    const first = makeActivity("first", "context-window.updated", {
      usedTokens: 180000,
      promptCacheTtlMs: 300000,
      promptCacheExpiresAt: "2026-03-23T00:05:00.000Z",
    });
    expect(deriveLatestContextWindowSnapshot([first])).toMatchObject({
      promptCacheTtlMs: 300000,
      promptCacheExpiresAt: "2026-03-23T00:05:00.000Z",
    });
    const next = makeActivity("next", "context-window.updated", { usedTokens: 120000 });
    expect(deriveLatestContextWindowSnapshot([first, next])).toMatchObject({
      promptCacheTtlMs: null,
      promptCacheExpiresAt: null,
    });
  });
  it.each(["context.fresh-session", "context.handoff"])(
    "stops at %s and accepts its next usage update",
    (kind) => {
      const events = [
        makeActivity("old", "context-window.updated", { usedTokens: 900 }),
        makeActivity("new", kind, {}),
      ];
      expect(deriveLatestContextWindowSnapshot(events)).toBeNull();
      expect(
        deriveLatestContextWindowSnapshot([
          ...events,
          makeActivity("usage", "context-window.updated", { usedTokens: 20 }),
        ])?.usedTokens,
      ).toBe(20);
    },
  );

  it("derives the latest valid context window snapshot", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 1000,
      }),
      makeActivity("activity-2", "tool.started", {}),
      makeActivity("activity-3", "context-window.updated", {
        usedTokens: 14_000,
        maxTokens: 258_000,
        compactsAutomatically: true,
        autoCompactThreshold: 200_000,
      }),
    ]);

    expect(snapshot).not.toBeNull();
    expect(snapshot?.usedTokens).toBe(14_000);
    expect(snapshot?.totalProcessedTokens).toBeNull();
    expect(snapshot?.maxTokens).toBe(258_000);
    expect(snapshot?.compactsAutomatically).toBe(true);
    expect(snapshot?.autoCompactThreshold).toBe(200_000);
  });

  it("measures usage against the compaction point and keeps the model limit", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 330_300,
        maxTokens: 1_000_000,
        compactsAutomatically: true,
        autoCompactThreshold: 367_000,
      }),
    ]);

    expect(snapshot).toMatchObject({
      maxTokens: 1_000_000,
      effectiveMaxTokens: 367_000,
      remainingTokens: 36_700,
    });
    expect(snapshot?.usedPercentage).toBeCloseTo(90, 5);
  });

  it.each([
    [1_000_000, 367_000, 367_000],
    [200_000, 367_000, 200_000],
    [200_000, null, 200_000],
    [null, 167_000, 167_000],
    [200_000, 0, 200_000],
    [0, null, null],
    [null, null, null],
  ])("limits %s with compaction at %s to %s", (maxTokens, autoCompactThreshold, expected) => {
    expect(effectiveContextLimit({ maxTokens, autoCompactThreshold })).toBe(expected);
  });

  it("ignores malformed payloads", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {}),
    ]);

    expect(snapshot).toBeNull();
  });

  it("keeps valid zero-usage snapshots", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 0,
        maxTokens: 100_000,
      }),
    ]);

    expect(snapshot).toMatchObject({
      usedTokens: 0,
      maxTokens: 100_000,
      remainingTokens: 100_000,
      usedPercentage: 0,
      remainingPercentage: 100,
    });
  });

  it("formats compact token counts", () => {
    expect(formatContextWindowTokens(999)).toBe("999");
    expect(formatContextWindowTokens(1400)).toBe("1.4k");
    expect(formatContextWindowTokens(14_000)).toBe("14k");
    expect(formatContextWindowTokens(258_000)).toBe("258k");
  });

  it("includes total processed tokens when available", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 81_659,
        totalProcessedTokens: 748_126,
        maxTokens: 258_400,
        lastUsedTokens: 81_659,
      }),
    ]);

    expect(snapshot?.usedTokens).toBe(81_659);
    expect(snapshot?.totalProcessedTokens).toBe(748_126);
  });
});

describe("compact before send", () => {
  const usage = makeActivity("measured", "context-window.updated", {
    usedTokens: 130000,
    promptCacheTtlMs: 300000,
  });
  it("uses the active turn and its own cache lifetime", () => {
    expect(compactBeforeSendOffer([usage], "continue", usage.turnId)).toEqual({
      tokens: 130000,
      deadline: Date.parse(usage.createdAt) + 300000,
      turnId: usage.turnId,
    });
    expect(compactBeforeSendOffer([usage], "continue", TurnId.make("other"))).toBeNull();
    expect(compactBeforeSendOffer([usage], " /compact notes", usage.turnId)).toBeNull();
    expect(compactBeforeSendOffer([usage], undefined, usage.turnId)).toBeNull();
  });
  it.each(["context.fresh-session", "context.handoff", "context-compaction"])(
    "respects %s",
    (kind) => {
      expect(
        compactBeforeSendOffer([usage, makeActivity("reset", kind, {})], "continue", usage.turnId),
      ).toBeNull();
    },
  );
});
