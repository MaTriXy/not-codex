import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  contextUsageTone,
  formatContextWindowCompactionMessage,
  hasAvailableClaudeCompactionProvider,
  hasDismissedResumeCompaction,
  shouldOfferResumeCompaction,
  resumeCompactionAvailableAtMs,
} from "./ContextWindowMeter.logic";

function claudeProvider(input: {
  instanceId: string;
  continuationGroupKey: string;
  enabled?: boolean;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make("claudeAgent"),
    continuation: { groupKey: input.continuationGroupKey },
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-24T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

describe("hasAvailableClaudeCompactionProvider", () => {
  const originalInstanceId = ProviderInstanceId.make("claude_original");

  it("rejects a fallback in a different locked continuation group", () => {
    const providers = deriveProviderInstanceEntries([
      claudeProvider({
        instanceId: originalInstanceId,
        continuationGroupKey: "claude:home:/original",
        enabled: false,
      }),
      claudeProvider({
        instanceId: "claude_other",
        continuationGroupKey: "claude:home:/other",
      }),
    ]);

    expect(
      hasAvailableClaudeCompactionProvider({
        providers,
        instanceId: originalInstanceId,
        lockedInstanceId: originalInstanceId,
      }),
    ).toBe(false);
  });

  it("accepts an enabled fallback in the locked continuation group", () => {
    const providers = deriveProviderInstanceEntries([
      claudeProvider({
        instanceId: originalInstanceId,
        continuationGroupKey: "claude:home:/original",
        enabled: false,
      }),
      claudeProvider({
        instanceId: "claude_fallback",
        continuationGroupKey: "claude:home:/original",
      }),
    ]);

    expect(
      hasAvailableClaudeCompactionProvider({
        providers,
        instanceId: originalInstanceId,
        lockedInstanceId: originalInstanceId,
      }),
    ).toBe(true);
  });
});

describe("contextUsageTone", () => {
  it.each([
    [0, "normal"],
    [79.9, "normal"],
    [80, "warning"],
    [89.9, "warning"],
    [90, "critical"],
    [100, "critical"],
  ] as const)("maps %s%% to %s", (percentage, tone) => {
    expect(contextUsageTone(percentage)).toBe(tone);
  });
});

describe("formatContextWindowCompactionMessage", () => {
  it("uses provider-aware copy", () => {
    expect(formatContextWindowCompactionMessage("Claude")).toBe(
      "Claude automatically compacts its context when needed.",
    );
  });

  it("shows the configured auto-compaction threshold", () => {
    expect(formatContextWindowCompactionMessage("Claude", 300_000)).toBe(
      "Compacts automatically at 300,000 tokens.",
    );
  });
});

describe("shouldOfferResumeCompaction", () => {
  const now = "2026-08-24T12:00:00.000Z";

  it("uses an exact deadline and rejects invalid reports", () => {
    const input = {
      provider: "claudeAgent",
      usedTokens: 120000,
      updatedAt: "2026-08-24T11:54:59.201Z",
      promptCacheTtlMs: 300000,
    };
    expect(resumeCompactionAvailableAtMs(input)).toBe(Date.parse("2026-08-24T11:59:59.201Z"));
    expect(resumeCompactionAvailableAtMs({ ...input, updatedAt: "bad" })).toBeNull();
    expect(resumeCompactionAvailableAtMs({ ...input, usedTokens: Number.NaN })).toBeNull();
  });

  it("uses the measured cache lifetime for a large Claude conversation", () => {
    const input = {
      provider: "claudeAgent",
      usedTokens: 100000,
      updatedAt: "2026-08-24T11:55:00.000Z",
      now,
    };
    expect(shouldOfferResumeCompaction({ ...input, promptCacheTtlMs: 300000 })).toBe(true);
    expect(shouldOfferResumeCompaction({ ...input, promptCacheTtlMs: 3600000 })).toBe(false);
    expect(shouldOfferResumeCompaction({ ...input, promptCacheTtlMs: 0 })).toBe(false);
    expect(
      shouldOfferResumeCompaction({ ...input, promptCacheTtlMs: 300000, provider: "codex" }),
    ).toBe(false);
    expect(
      shouldOfferResumeCompaction({ ...input, promptCacheTtlMs: 300000, usedTokens: 99999 }),
    ).toBe(false);
  });

  it("matches Claude's old-session age and context thresholds", () => {
    expect(
      shouldOfferResumeCompaction({
        provider: "claudeAgent",
        usedTokens: 100_000,
        updatedAt: "2026-08-24T10:50:00.000Z",
        now,
      }),
    ).toBe(true);
  });

  it("does not prompt for recent, smaller, or non-Claude sessions", () => {
    expect(
      shouldOfferResumeCompaction({
        provider: "claudeAgent",
        usedTokens: 99_999,
        updatedAt: "2026-08-24T10:00:00.000Z",
        now,
      }),
    ).toBe(false);
    expect(
      shouldOfferResumeCompaction({
        provider: "claudeAgent",
        usedTokens: 200_000,
        updatedAt: "2026-08-24T10:51:00.000Z",
        now,
      }),
    ).toBe(false);
    expect(
      shouldOfferResumeCompaction({
        provider: "codex",
        usedTokens: 300_000,
        updatedAt: "2026-08-24T09:00:00.000Z",
        now,
      }),
    ).toBe(false);
  });
});

describe("hasDismissedResumeCompaction", () => {
  it("recognizes the native resume dialog's permanent dismissal", () => {
    expect(
      hasDismissedResumeCompaction([
        {
          kind: "user-input.resolved",
          payload: {
            answers: {
              "This session is 2h 0m old and uses 250,000 tokens. Compact it before continuing?":
                "Don't ask again",
            },
          },
        },
      ]),
    ).toBe(true);
  });

  it("ignores unrelated or malformed resolved questions", () => {
    expect(
      hasDismissedResumeCompaction([
        {
          kind: "user-input.resolved",
          payload: { answers: { "Show this setup reminder?": "Don't ask again" } },
        },
        { kind: "user-input.resolved", payload: null },
      ]),
    ).toBe(false);
  });
});
