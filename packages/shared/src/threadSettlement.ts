import { threadPullRequests, visibleBranchStatus } from "./sourceControl.ts";
import {
  matchesThreadPullRequest as samePullRequest,
  resolveThreadPullRequestChains,
  type ThreadPullRequestStatus as SettlementPr,
} from "./threadPullRequests.ts";
import type { OrchestrationThreadShell, ThreadLinkedPullRequest } from "@notcodex/contracts";

export const CHANGE_REQUEST_SETTLE_IDLE_MS = 60 * 60 * 1_000;

export type ChangeRequestStateLike = "open" | "closed" | "merged";

function terminalResult(detail: SettlementPr, shared: SettlementPr | null): SettlementPr {
  if (shared && shared.state !== "open") {
    if (shared.state === "merged" && (detail.state !== "merged" || !detail.terminalAt))
      return shared;
    if (
      shared.state === "closed" &&
      detail.state === "closed" &&
      shared.terminalAt &&
      (!detail.terminalAt || Date.parse(shared.terminalAt) > Date.parse(detail.terminalAt))
    )
      return shared;
  }
  return detail;
}

// Branch status is shared across rows. A linked PR must have its own resolved
// result, and an agent's link needs evidence that this is the branch's PR.
export function settlementPullRequestState(
  thread: Pick<
    OrchestrationThreadShell,
    | "createdAt"
    | "latestUserMessageAt"
    | "linkedPullRequest"
    | "additionalPullRequests"
    | "pullRequestDiscovery"
  >,
  branch: SettlementPr | null,
  detail: SettlementPr | null,
  additional: readonly SettlementPr[] = [],
  options?: { readonly requireTerminalAt: boolean },
): ChangeRequestStateLike | null {
  branch = visibleBranchStatus(thread, branch);
  const links = threadPullRequests(thread);
  const anchor = Math.max(
    Date.parse(thread.createdAt),
    Date.parse(thread.latestUserMessageAt ?? thread.createdAt),
  );
  if (!links.length) {
    if (!branch || branch.explicitlyLinked) return null;
    if (branch.state === "open") return branch.state;
    if (!branch.terminalAt) return options?.requireTerminalAt ? null : branch.state;
    return Date.parse(branch.terminalAt) >= anchor ? branch.state : null;
  }
  const eligible: ThreadLinkedPullRequest[] = [];
  const statuses: SettlementPr[] = [];
  const owners = new Set<ThreadLinkedPullRequest>();
  for (const link of links) {
    const live =
      link === thread.linkedPullRequest
        ? detail
        : additional.find((pr) => samePullRequest(link, pr));
    const resolved = live ?? link.snapshot;
    if (!resolved || !samePullRequest(link, resolved)) return null;
    if (resolved.state === "open") return "open";
    const shared = branch && samePullRequest(link, branch) ? branch : null;
    if (shared?.state === "open" && link.source === "agent") return null;
    const result = terminalResult(resolved, shared);
    // A link added after completion cannot connect two otherwise unrelated stacks.
    if (
      link.linkedAt &&
      (!result.terminalAt || Date.parse(result.terminalAt) < Date.parse(link.linkedAt))
    ) {
      if (shared) return null;
      continue;
    }
    const remembered = thread.pullRequestDiscovery?.branchPullRequest;
    if (
      link.source !== "agent" ||
      shared ||
      (!branch && remembered && samePullRequest(remembered, resolved))
    )
      owners.add(link);
    eligible.push(link);
    statuses.push(
      result === resolved
        ? resolved
        : {
            ...resolved,
            state: result.state,
            ...(result.terminalAt ? { terminalAt: result.terminalAt } : {}),
          },
    );
  }
  if (!owners.size) return null;
  let latest = -Infinity;
  let state: ChangeRequestStateLike | null = null;
  const candidates =
    owners.size === eligible.length
      ? statuses
      : resolveThreadPullRequestChains(eligible, statuses).flatMap(({ layers }) =>
          layers.some(({ link }) => owners.has(link)) ? layers.map(({ status }) => status) : [],
        );
  for (const result of candidates) {
    if (!result) continue;
    // Old servers supplied state alone. Preserve the idle guard for those links.
    if (options?.requireTerminalAt && !result.terminalAt) continue;
    const ended = result.terminalAt ? Date.parse(result.terminalAt) : anchor;
    if (ended >= anchor && ended > latest) {
      latest = ended;
      state = result.state;
    }
  }
  return state;
}

export function threadLastActivityAt(
  shell: Pick<OrchestrationThreadShell, "latestUserMessageAt" | "latestTurn">,
): string | null {
  const candidates = [
    shell.latestUserMessageAt,
    shell.latestTurn?.requestedAt,
    shell.latestTurn?.startedAt,
    shell.latestTurn?.completedAt,
  ];
  let latest: string | null = null;
  let latestTimestamp = Number.NEGATIVE_INFINITY;

  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const timestamp = Date.parse(candidate);
    if (timestamp > latestTimestamp) {
      latest = candidate;
      latestTimestamp = timestamp;
    }
  }

  return latest;
}

/**
 * A queued turn start lives for at most this long: session adoption takes
 * seconds, so a user message still unadopted after the grace window is a
 * failed start (or stale data — shells from older servers can carry user
 * messages with no latestTurn at all), not pending work. Without this bound
 * such threads would be permanently unsettleable.
 */
export const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1_000;

/**
 * A user message no turn has picked up yet: the turn.start command was
 * dispatched (message-sent + turn-start-requested) but no session has
 * adopted it, so `session` is still null and the pending work is invisible
 * to the session-status checks. Detectable as a user message strictly newer
 * than every timestamp on the latest turn — on adoption the new turn's
 * requestedAt equals the message time, clearing the condition — and only
 * within the adoption grace window.
 */
export function hasQueuedTurnStart(
  shell: Pick<OrchestrationThreadShell, "latestUserMessageAt" | "latestTurn" | "session">,
  options: { readonly now: string },
): boolean {
  if (shell.latestUserMessageAt == null) return false;
  // A failed session start clears the queued state: the failure is already
  // visible (status edge / error).
  if (shell.session?.status === "error") return false;
  const messageAt = Date.parse(shell.latestUserMessageAt);
  if (Number.isNaN(messageAt)) return false;
  const nowMs = Date.parse(options.now);
  if (Number.isNaN(nowMs)) return false;
  // Bounded on both sides: message timestamps originate on whichever device
  // sent the message, so a clock ahead of this one yields a negative age
  // that would otherwise hold the queued state for the whole skew. Mirrors
  // the decider's guard.
  if (Math.abs(nowMs - messageAt) > QUEUED_TURN_START_GRACE_MS) return false;
  const turn = shell.latestTurn;
  if (turn === null) return true;
  return [turn.requestedAt, turn.startedAt, turn.completedAt].every(
    (candidate) => candidate == null || Date.parse(candidate) < messageAt,
  );
}
