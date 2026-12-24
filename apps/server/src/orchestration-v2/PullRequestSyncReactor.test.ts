import { ProjectId, ThreadId, PullRequestBusyError } from "@notcodex/contracts";
import { GitHubCliRateLimitError } from "../sourceControl/GitHubCli.ts";
import { it, expect } from "vite-plus/test";
import { snapshotInterval, snapshotUpdate, snapshotPauseMs } from "./PullRequestSyncReactor.ts";

const now = "2026-05-05T12:00:00.000Z";
const ms = Date.parse(now);
const link = {
  projectId: ProjectId.make("p"),
  repository: "team/example",
  number: 42,
  url: "https://github.com/team/example/pull/42/files",
};
const entry = { link, threadId: ThreadId.make("t"), branch: false };
const detail = {
  ...link,
  url: link.url.replace("/files", ""),
  title: "Update",
  state: "open" as const,
  mergedAt: null,
  closedAt: null,
  updatedAt: now,
  baseBranch: "main",
  headBranch: "topic",
  provider: "github" as const,
  mergeability: "mergeable" as const,
  additions: 5,
  deletions: 3,
  changedFiles: 1,
  isDraft: false,
};
const snapshot = snapshotUpdate(entry, detail, now)!.snapshot;

it("pauses queued reads for provider quota failures and respects the work budget", () => {
  const rateLimit = new GitHubCliRateLimitError({
    command: "gh",
    cwd: "/repo",
    cause: new Error("refused"),
  });
  expect(
    snapshotPauseMs(new Error("operation", { cause: new Error("provider", { cause: rateLimit }) })),
  ).toBe(900000);
  expect(
    snapshotPauseMs(new PullRequestBusyError({ host: "github.com", retryAfterMs: 1500 })),
  ).toBe(1500);
  expect(snapshotPauseMs(new Error("unexpected failure"))).toBe(0);
});
it("refreshes quiet PRs slowly and waits for missing merge times", () => {
  expect(snapshotInterval(undefined, ms)).toBe(0);
  expect(snapshotInterval(snapshot, ms)).toBe(60000);
  expect(snapshotInterval(snapshot, ms + 1800000)).toBe(300000);
  expect(snapshotInterval({ ...snapshot, state: "merged" }, ms)).toBe(900000);
  expect(snapshotInterval({ ...snapshot, state: "merged", terminalAt: now }, ms)).toBe(Infinity);
  expect(snapshotInterval({ ...snapshot, state: "closed", terminalAt: now }, ms)).toBe(900000);
  expect(snapshotInterval({ ...snapshot, state: "closed", terminalAt: now }, ms + 86400000)).toBe(
    Infinity,
  );
});
it("saves a canonical URL but never mixes hosts, projects or numbers", () => {
  expect(snapshot.url).toBe(detail.url);
  expect(snapshotUpdate(entry, { ...detail, projectId: ProjectId.make("other") }, now)).toBeNull();
  expect(snapshotUpdate(entry, { ...detail, number: 44 }, now)).toBeNull();
  expect(
    snapshotUpdate(
      entry,
      { ...detail, url: detail.url.replace("github.com", "other.example") },
      now,
    ),
  ).toBeNull();
});
it("avoids timestamp churn, preserves known mergeability and never regresses a merge", () => {
  const current = { ...entry, link: { ...link, snapshot } };
  const later = "2026-05-05T12:02:00.000Z";
  expect(snapshotUpdate(current, detail, later)).toBeNull();
  expect(snapshotUpdate(current, { ...detail, mergeability: "unknown" }, later)).toBeNull();
  const update = snapshotUpdate(
    current,
    { ...detail, state: "merged", mergedAt: later, updatedAt: later },
    later,
  );
  expect(update?.snapshot.terminalAt).toBe(later);
  expect(
    snapshotUpdate(
      { ...entry, link: { ...link, snapshot: update!.snapshot } },
      { ...detail, updatedAt: later },
      later,
    ),
  ).toBeNull();
});
