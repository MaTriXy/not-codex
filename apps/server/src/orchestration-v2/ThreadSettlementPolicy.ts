import type { OrchestrationThreadShell, ThreadSettlementSettings } from "@notcodex/contracts";
import { backgroundWait } from "@notcodex/shared/backgroundTasks";
import { visibleThreadPullRequest } from "@notcodex/shared/sourceControl";
import {
  CHANGE_REQUEST_SETTLE_IDLE_MS,
  hasQueuedTurnStart,
  settlementPullRequestState,
  threadLastActivityAt,
} from "@notcodex/shared/threadSettlement";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { isPullRequestReserved } from "../vcs/PullRequestOwnership.ts";

type Candidate = Pick<
  OrchestrationThreadShell,
  | "latestTurn"
  | "latestUserMessageAt"
  | "createdAt"
  | "session"
  | "archivedAt"
  | "settledAt"
  | "settledOverride"
  | "backgroundLiveness"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "backgroundTasks"
  | "pinnedAt"
  | "snoozedUntil"
  | "snoozedAt"
  | "linkedPullRequest"
  | "additionalPullRequests"
  | "pullRequestDiscovery"
>;

export function resolveAutoSettlementAt(
  thread: Candidate,
  settings: ThreadSettlementSettings,
  now: number,
  reserved = false,
): string | null {
  const wake = thread.snoozedUntil;
  const snoozed = wake != null && Date.parse(wake) > now;
  if (
    thread.archivedAt ||
    thread.pinnedAt ||
    thread.settledAt ||
    thread.settledOverride === "settled" ||
    (thread.settledOverride === "active" && !(snoozed && thread.snoozedAt)) ||
    thread.backgroundLiveness ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    backgroundWait(thread.backgroundTasks) ||
    thread.session?.status === "starting" ||
    thread.session?.status === "running" ||
    thread.latestTurn?.state === "running" ||
    hasQueuedTurnStart(thread, { now: DateTime.formatIso(DateTime.makeUnsafe(now)) })
  )
    return null;

  const activity = threadLastActivityAt(thread) ?? thread.createdAt;
  const branch = reserved
    ? null
    : (thread.pullRequestDiscovery?.branchPullRequest?.snapshot ?? null);
  // A snooze on a reopened thread grants a new PR cutoff. Older merges cannot park it again.
  const anchor =
    thread.settledOverride === "active" &&
    thread.snoozedAt &&
    Date.parse(thread.snoozedAt) > Date.parse(thread.latestUserMessageAt ?? thread.createdAt)
      ? { ...thread, latestUserMessageAt: thread.snoozedAt }
      : thread;
  const state = settlementPullRequestState(anchor, branch, null, [], { requireTerminalAt: true });
  if (state === "closed" || (state === "merged" && settings.onMerge)) {
    return settings.waitForIdle === false ||
      Date.parse(activity) < now - CHANGE_REQUEST_SETTLE_IDLE_MS
      ? activity
      : null;
  }
  if (
    snoozed ||
    settings.afterDays === null ||
    (settings.keepPullRequests && visibleThreadPullRequest(thread))
  )
    return null;
  const idleSince = wake && Date.parse(wake) > Date.parse(activity) ? wake : activity;
  return Date.parse(idleSince) < now - settings.afterDays * 86_400_000 ? idleSince : null;
}

export const checkAutoSettlement = Effect.fn("ThreadSettlement.check")(function* (
  sql: SqlClient.SqlClient,
  thread: Candidate,
  settings: ThreadSettlementSettings,
  now: number,
) {
  const at = resolveAutoSettlementAt(thread, settings, now);
  const branch = thread.pullRequestDiscovery?.branchPullRequest?.snapshot;
  if (!at || thread.linkedPullRequest || !branch || branch.state === "open") return at;
  return (yield* isPullRequestReserved(sql, branch))
    ? resolveAutoSettlementAt(thread, settings, now, true)
    : at;
});
