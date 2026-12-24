import {
  ProjectId,
  type OrchestrationThreadShell,
  type ThreadSettlementSettings,
} from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveAutoSettlementAt } from "./ThreadSettlementPolicy.ts";

const createdAt = "2026-12-01T00:00:00.000Z";
const terminalAt = "2026-12-10T00:00:00.000Z";
const now = "2026-12-11T00:00:00.000Z";
const link = {
  number: 42,
  url: "https://github.com/owner/project/pull/42",
  repository: "owner/project",
  projectId: ProjectId.make("p"),
  linkedAt: createdAt,
};
const merged = {
  ...link,
  snapshot: {
    number: 42,
    url: link.url,
    provider: "github" as const,
    title: "Change",
    state: "merged" as const,
    headRef: "feature",
    baseRef: "main",
    terminalAt,
    updatedAt: terminalAt,
    syncedAt: now,
    isDraft: false,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    mergeability: "unknown" as const,
  },
};
const settings = { afterDays: 3, onMerge: true, keepPullRequests: true };
const evaluate = (
  patch: Partial<OrchestrationThreadShell>,
  options: ThreadSettlementSettings = settings,
) =>
  resolveAutoSettlementAt(
    {
      createdAt,
      latestTurn: null,
      latestUserMessageAt: null,
      session: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...patch,
    },
    options,
    Date.parse(now),
  );

describe("automatic settlement", () => {
  it("uses real activity and lets a snoozed thread wake before inactivity applies", () => {
    expect(evaluate({})).toBe(createdAt);
    expect(evaluate({ latestUserMessageAt: terminalAt })).toBeNull();
    expect(evaluate({ snoozedUntil: terminalAt })).toBeNull();
    expect(evaluate({ snoozedUntil: "2027-01-01T00:00:00.000Z" })).toBeNull();
    expect(evaluate({ snoozedUntil: "2026-12-04T00:00:00.000Z" })).toBe("2026-12-04T00:00:00.000Z");
  });
  it("only settles finished owned changes after the last user message", () => {
    const agent = { ...merged, source: "agent" as const };
    const discovery = { branchPullRequest: merged, dismissed: [] };
    expect(evaluate({ linkedPullRequest: merged })).toBe(createdAt);
    expect(evaluate({ linkedPullRequest: agent })).toBeNull();
    expect(evaluate({ linkedPullRequest: agent, pullRequestDiscovery: discovery })).toBe(createdAt);
    expect(evaluate({ pullRequestDiscovery: discovery })).toBe(createdAt);
    expect(evaluate({ linkedPullRequest: merged, latestUserMessageAt: now })).toBeNull();
    expect(
      evaluate({
        linkedPullRequest: merged,
        additionalPullRequests: [{ ...link, number: 43, url: link.url + "3" }],
      }),
    ).toBeNull();
    expect(evaluate({ linkedPullRequest: merged }, { ...settings, onMerge: false })).toBeNull();
    expect(
      evaluate(
        { linkedPullRequest: { ...merged, snapshot: { ...merged.snapshot, state: "closed" } } },
        { ...settings, onMerge: false },
      ),
    ).toBe(createdAt);
  });
  it("does not treat an old state without a completion time as a new merge", () => {
    const { terminalAt: _, ...snapshot } = merged.snapshot;
    const { linkedAt: __, ...legacy } = link;
    expect(evaluate({ linkedPullRequest: { ...legacy, snapshot } })).toBeNull();
  });
  it("preserves the recent activity window and supports immediate PR settlement", () => {
    const recent = "2026-12-10T23:55:00.000Z";
    const thread = {
      latestUserMessageAt: recent,
      linkedPullRequest: { ...merged, snapshot: { ...merged.snapshot, terminalAt: now } },
    };
    expect(evaluate(thread)).toBeNull();
    expect(evaluate(thread, { ...settings, waitForIdle: false })).toBe(recent);
    expect(
      evaluate({ ...thread, hasPendingApprovals: true }, { ...settings, waitForIdle: false }),
    ).toBeNull();
  });
  it("keeps PR changes separate from the inactivity preference", () => {
    const thread = {
      linkedPullRequest: { ...merged, snapshot: { ...merged.snapshot, state: "open" as const } },
    };
    expect(evaluate(thread)).toBeNull();
    expect(evaluate(thread, { ...settings, keepPullRequests: false })).toBe(createdAt);
  });
  it("respects pins, requests, and explicit returns to active work", () => {
    for (const patch of [
      { pinnedAt: now },
      { hasPendingUserInput: true },
      { hasPendingApprovals: true },
      { archivedAt: now },
      { settledOverride: "active" as const },
    ]) {
      expect(evaluate({ ...patch, linkedPullRequest: merged })).toBeNull();
    }
  });
  it("accepts a merge after a snooze but never a stale merge from before the snooze", () => {
    const snoozed = {
      settledOverride: "active" as const,
      snoozedUntil: "2027-01-01T00:00:00.000Z",
      linkedPullRequest: merged,
    };
    expect(evaluate({ ...snoozed, snoozedAt: createdAt })).toBe(createdAt);
    expect(evaluate({ ...snoozed, snoozedAt: now })).toBeNull();
  });
});
