import {
  ProjectId,
  EventId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThreadShell,
} from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  settlementPullRequestState,
  canSettle,
  canSnooze,
  effectiveSnoozed,
  effectiveSettled,
  hasQueuedTurnStart,
  threadLastActivityAt,
  type ChangeRequestStateLike,
} from "./threadSettled.ts";

const NOW = "2026-04-10T00:00:00.000Z";
const FRESH = "2026-04-09T00:00:00.000Z";
const STALE = "2026-04-06T23:59:59.999Z";

describe("settlementPullRequestState", () => {
  const url = "https://github.com/owner/project/pull/42";
  const link = {
    projectId: ProjectId.make("project-1"),
    repository: "owner/project",
    number: 42,
    url,
    linkedAt: STALE,
  };
  const thread = { createdAt: STALE, latestUserMessageAt: null, linkedPullRequest: link };
  const closed = { number: 42, url, state: "closed" as const };
  const merged = { ...closed, state: "merged" as const, terminalAt: FRESH };

  it("does not settle a dismissed branch PR on refresh", () => {
    const remembered = {
      ...thread,
      linkedPullRequest: null,
      pullRequestDiscovery: { branchPullRequest: link, dismissed: [url + "/files"] },
    };
    expect(settlementPullRequestState(remembered, merged, merged)).toBeNull();
    expect(
      settlementPullRequestState({ ...remembered, pullRequestDiscovery: null }, merged, null),
    ).toBe("merged");
  });

  it("settles from saved results while keeping unsynced or unrelated agent links active", () => {
    const snapshot = {
      ...merged,
      provider: "github" as const,
      updatedAt: FRESH,
      syncedAt: FRESH,
      title: "PR",
      headRef: "feature",
      baseRef: "main",
      isDraft: false,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      mergeability: "unknown" as const,
    };
    const saved = { ...thread, linkedPullRequest: { ...link, snapshot } };
    expect(settlementPullRequestState(saved, null, null)).toBe("merged");
    const agent = { ...saved, linkedPullRequest: { ...link, snapshot, source: "agent" as const } };
    expect(settlementPullRequestState(agent, null, null)).toBeNull();
    expect(
      settlementPullRequestState(
        { ...agent, pullRequestDiscovery: { branchPullRequest: link, dismissed: [] } },
        null,
        null,
      ),
    ).toBe("merged");
    const other = { ...link, number: 43, url: url.replace("42", "43") };
    expect(
      settlementPullRequestState({ ...saved, additionalPullRequests: [other] }, null, null),
    ).toBeNull();
    expect(
      settlementPullRequestState({ ...saved, latestUserMessageAt: NOW }, null, null),
    ).toBeNull();
    expect(settlementPullRequestState(saved, null, { ...closed, state: "open" })).toBe("open");
  });

  it("keeps unfinished batches active and uses the latest owned outcome", () => {
    const other = { ...link, number: 43, url: url.replace("42", "43") };
    const multiple = { ...thread, additionalPullRequests: [other] };
    const later = { ...other, state: "closed" as const, terminalAt: NOW };
    expect(settlementPullRequestState(multiple, merged, merged)).toBeNull();
    expect(
      settlementPullRequestState(multiple, merged, merged, [{ ...later, state: "open" }]),
    ).toBe("open");
    expect(settlementPullRequestState(multiple, merged, merged, [later])).toBe("closed");
    expect(
      settlementPullRequestState(
        { ...thread, additionalPullRequests: [{ ...other, source: "agent" }] },
        merged,
        merged,
        [later],
      ),
    ).toBe("merged");
    expect(
      settlementPullRequestState(multiple, merged, merged, [
        { ...later, url: later.url.replace("owner", "fork") },
      ]),
    ).toBeNull();
  });

  it("shares the latest outcome only within a stack the thread owns", () => {
    const target = { ...link, number: 43, url: url.replace("42", "43"), source: "agent" as const };
    const multiple = {
      ...thread,
      linkedPullRequest: { ...link, source: "agent" as const },
      additionalPullRequests: [target],
    };
    const bottom = { ...merged, headRef: "feature", baseRef: "main" };
    const upper = {
      ...target,
      headRef: "next",
      baseRef: "feature",
      state: "closed" as const,
      terminalAt: NOW,
    };
    expect(settlementPullRequestState(multiple, null, bottom, [upper])).toBeNull();
    expect(settlementPullRequestState(multiple, bottom, bottom, [upper])).toBe("closed");
    expect(
      settlementPullRequestState(multiple, bottom, bottom, [{ ...upper, baseRef: "other" }]),
    ).toBe("merged");
    expect(
      settlementPullRequestState(multiple, bottom, bottom, [{ ...upper, state: "open" }]),
    ).toBe("open");
    const native = { number: 11, position: 1, size: 2, base: "main" };
    expect(
      settlementPullRequestState(multiple, bottom, { ...bottom, stack: native }, [
        { ...upper, baseRef: "other", stack: { ...native, position: 2 } },
      ]),
    ).toBe("closed");
    expect(
      settlementPullRequestState(
        { ...multiple, latestUserMessageAt: "2026-04-09T15:00:00Z" },
        bottom,
        bottom,
        [upper],
      ),
    ).toBe("closed");
    expect(
      settlementPullRequestState(
        { ...multiple, additionalPullRequests: [{ ...target, linkedAt: "2026-04-11T00:00:00Z" }] },
        bottom,
        bottom,
        [upper],
      ),
    ).toBe("merged");
  });

  it("shares branch evidence only with threads linked before the merge", () => {
    expect(settlementPullRequestState(thread, merged, closed)).toBe("merged");
    const agent = { ...thread, linkedPullRequest: { ...link, source: "agent" as const } };
    expect(settlementPullRequestState(agent, merged, closed)).toBe("merged");
    const reserved = { ...merged, explicitlyLinked: true as const };
    expect(settlementPullRequestState(agent, reserved, closed)).toBe("merged");
    expect(
      settlementPullRequestState({ ...agent, linkedPullRequest: null }, reserved, null),
    ).toBeNull();
    expect(settlementPullRequestState(agent, null, merged)).toBeNull();
    expect(settlementPullRequestState(agent, { ...merged, state: "open" }, merged)).toBeNull();
    expect(
      settlementPullRequestState(
        { ...thread, linkedPullRequest: { ...link, linkedAt: NOW } },
        merged,
        closed,
      ),
    ).toBeNull();
    expect(settlementPullRequestState({ ...thread, createdAt: NOW }, merged, closed)).toBeNull();
    expect(
      settlementPullRequestState({ ...thread, latestUserMessageAt: NOW }, merged, closed),
    ).toBeNull();
    expect(
      settlementPullRequestState(
        { ...thread, linkedPullRequest: null, latestUserMessageAt: NOW },
        merged,
        null,
      ),
    ).toBeNull();
  });

  it("requires a matching linked result even when branches share a name", () => {
    expect(settlementPullRequestState(thread, merged, null)).toBeNull();
    expect(settlementPullRequestState(thread, merged, { ...closed, state: "open" })).toBe("open");
    for (const other of [
      { ...merged, number: 43 },
      { ...merged, url: url.replace("owner", "fork") },
      { ...merged, url: url.replace("github.com", "github.local") },
    ]) {
      expect(settlementPullRequestState(thread, other, closed)).toBeNull();
      expect(settlementPullRequestState(thread, merged, other)).toBeNull();
    }
  });

  it("prefers the latest close after a reopen and never downgrades a merge", () => {
    const reopened = { ...closed, terminalAt: FRESH };
    const old = { ...closed, terminalAt: "2026-04-05T00:00:00Z" };
    expect(settlementPullRequestState(thread, reopened, old)).toBe("closed");
    expect(settlementPullRequestState(thread, old, reopened)).toBe("closed");
    expect(settlementPullRequestState(thread, reopened, merged)).toBe("merged");
    expect(settlementPullRequestState(thread, null, merged)).toBe("merged");
    expect(settlementPullRequestState({ ...thread, linkedPullRequest: null }, closed, null)).toBe(
      "closed",
    );
  });
});

function makeShell(input: {
  readonly settledOverride?: "settled" | "active" | null;
  readonly activityAt: string | null;
  readonly sessionStatus?: "starting" | "running";
  readonly pending?: "approval" | "user-input";
}): OrchestrationThreadShell {
  const threadId = ThreadId.make("thread-1");
  return {
    id: threadId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn:
      input.activityAt === null
        ? null
        : {
            turnId: TurnId.make("turn-1"),
            state: "completed",
            requestedAt: input.activityAt,
            startedAt: null,
            completedAt: null,
            assistantMessageId: null,
          },
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: input.settledOverride ?? null,
    settledAt: input.settledOverride === "settled" ? NOW : null,
    session:
      input.sessionStatus === undefined
        ? null
        : {
            threadId,
            status: input.sessionStatus,
            providerName: "Codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: NOW,
          },
    latestUserMessageAt: null,
    hasPendingApprovals: input.pending === "approval",
    hasPendingUserInput: input.pending === "user-input",
    hasActionableProposedPlan: false,
  };
}

it("uses server decisions when configured and preserves local rules for older environments", () => {
  const shell = makeShell({ activityAt: STALE });
  const options = { now: NOW, autoSettleAfterDays: 1, changeRequestState: "merged" as const };
  expect(effectiveSettled(shell, options)).toBe(true);
  expect(effectiveSettled(shell, { ...options, serverManaged: true })).toBe(false);
  expect(
    effectiveSettled(
      { ...shell, settledOverride: "settled", settledAt: STALE },
      { ...options, serverManaged: true },
    ),
  ).toBe(true);
});

it("keeps awaited work visible and raises a snoozed thread only when the user must act", () => {
  const shell = {
    taskId: "shell",
    activityId: EventId.make("start"),
    startedAt: "2026-01-01T00:00:00Z",
    taskType: "local_bash",
  } as const;
  const options = { now: NOW };
  const idle = {
    ...makeShell({ activityAt: STALE, settledOverride: "settled" }),
    snoozedUntil: "2027-01-01T00:00:00Z",
    snoozedAt: FRESH,
  };
  const working = { ...idle, backgroundTasks: [{ ...shell, wait: "working" }] } as const;
  const input = {
    ...idle,
    backgroundTasks: [...working.backgroundTasks, { ...shell, taskId: "login", wait: "input" }],
  } as const;
  expect(canSettle(idle, options)).toBe(true);
  for (const thread of [working, input]) {
    expect(canSettle(thread, options)).toBe(false);
    expect(effectiveSettled(thread, { ...options, autoSettleAfterDays: 1 })).toBe(false);
  }
  expect(canSnooze(working, options)).toBe(true);
  expect(effectiveSnoozed(working, options)).toBe(true);
  expect(canSnooze(input, options)).toBe(false);
  expect(effectiveSnoozed(input, options)).toBe(false);
});

describe("threadLastActivityAt", () => {
  it("returns the latest real user or turn activity and ignores thread/session updates", () => {
    const shell = makeShell({ activityAt: null, sessionStatus: "running" });
    const withActivity: OrchestrationThreadShell = {
      ...shell,
      latestUserMessageAt: "2026-04-04T00:00:00.000Z",
      latestTurn: {
        turnId: TurnId.make("turn-1"),
        state: "completed",
        requestedAt: "2026-04-03T00:00:00.000Z",
        startedAt: "2026-04-05T00:00:00.000Z",
        completedAt: "2026-04-06T00:00:00.000Z",
        assistantMessageId: null,
      },
    };

    expect(threadLastActivityAt(withActivity)).toBe("2026-04-06T00:00:00.000Z");
    expect(threadLastActivityAt(shell)).toBeNull();
  });
});

describe("effectiveSettled", () => {
  it("can exempt threads with a PR from inactivity without changing merge or close behavior", () => {
    const thread = makeShell({ activityAt: STALE });
    const link = {
      projectId: thread.projectId,
      repository: "owner/project",
      number: 42,
      url: "https://github.com/owner/project/pull/42",
    };
    const options = { now: NOW, autoSettleAfterDays: 3, autoSettleKeepPullRequests: true };
    const linked = { ...thread, linkedPullRequest: link };
    expect(effectiveSettled(thread, options)).toBe(true);
    expect(effectiveSettled(linked, options)).toBe(false);
    expect(effectiveSettled(linked, { ...options, autoSettleKeepPullRequests: false })).toBe(true);
    expect(effectiveSettled(linked, { ...options, changeRequestState: "merged" })).toBe(true);
    expect(effectiveSettled(linked, { ...options, changeRequestState: "closed" })).toBe(true);
    expect(effectiveSettled(thread, { ...options, changeRequestState: "open" })).toBe(false);
    expect(
      effectiveSettled(
        { ...thread, pullRequestDiscovery: { branchPullRequest: link, dismissed: [] } },
        options,
      ),
    ).toBe(false);
    expect(
      effectiveSettled(
        { ...thread, pullRequestDiscovery: { branchPullRequest: link, dismissed: [link.url] } },
        options,
      ),
    ).toBe(true);
  });

  const overrideCases = [null, "settled", "active"] as const;
  const changeRequestStates = [undefined, "open", "merged"] as const;
  const inactivityCases = [
    ["fresh", FRESH],
    ["stale", STALE],
    ["no-activity", null],
  ] as const;
  const runningCases = [false, true] as const;
  const pendingCases = [undefined, "approval", "user-input"] as const;
  const truthTable = overrideCases.flatMap((settledOverride) =>
    changeRequestStates.flatMap((changeRequestState) =>
      inactivityCases.flatMap(([inactivity, activityAt]) =>
        runningCases.flatMap((running) =>
          pendingCases.map((pending) => ({
            settledOverride,
            changeRequestState,
            inactivity,
            activityAt,
            running,
            pending,
            // Settled iff nothing blocks (pending work / live session) AND
            // the override says settled, or (with no override) a merged PR
            // or staleness auto-settles. The "active" pin suppresses both
            // auto signals.
            expected:
              pending === undefined &&
              !running &&
              (settledOverride === "settled" ||
                (settledOverride === null &&
                  (changeRequestState === "merged" || inactivity === "stale"))),
          })),
        ),
      ),
    ),
  );

  it.each(truthTable)(
    "override=$settledOverride pr=$changeRequestState inactivity=$inactivity running=$running pending=$pending",
    ({ settledOverride, changeRequestState, activityAt, running, pending, expected }) => {
      const shell = makeShell({
        settledOverride,
        activityAt,
        ...(running ? { sessionStatus: "running" as const } : {}),
        ...(pending === undefined ? {} : { pending }),
      });
      const changeRequestOptions =
        changeRequestState === undefined
          ? {}
          : { changeRequestState: changeRequestState as ChangeRequestStateLike };

      expect(
        effectiveSettled(shell, {
          now: NOW,
          autoSettleAfterDays: 3,
          ...changeRequestOptions,
        }),
      ).toBe(expected);
    },
  );

  it("can disable settling on merge independently of closed PRs and inactivity", () => {
    const shell = makeShell({ activityAt: "2026-04-01T00:00:00.000Z" });
    const options = {
      now: NOW,
      autoSettleAfterDays: null,
      autoSettleOnMerge: false,
      changeRequestState: "merged" as const,
    };
    expect(effectiveSettled(shell, options)).toBe(false);
    expect(effectiveSettled(shell, { ...options, changeRequestState: "closed" })).toBe(true);
    expect(effectiveSettled(shell, { ...options, autoSettleAfterDays: 3 })).toBe(true);
  });

  it("treats closed change requests like merged ones", () => {
    const shell = makeShell({ activityAt: null });
    expect(
      effectiveSettled(shell, {
        now: NOW,
        autoSettleAfterDays: null,
        changeRequestState: "closed",
      }),
    ).toBe(true);
  });

  it("does not re-settle a warm thread on the merge signal: a message sent in a settled thread keeps it active until idle", () => {
    // The merge signal never clears, so without the idle guard a follow-up
    // message would un-settle the row only until its turn completed, then
    // snap straight back into the settled tail.
    const justActive = makeShell({ activityAt: "2026-04-09T23:30:00.000Z" });
    // The idle gate is strict: activity exactly one hour old is still warm.
    const boundary = makeShell({ activityAt: "2026-04-09T23:00:00.000Z" });
    const idle = makeShell({ activityAt: "2026-04-09T22:59:59.999Z" });

    for (const changeRequestState of ["merged", "closed"] as const) {
      expect(
        effectiveSettled(justActive, {
          now: NOW,
          autoSettleAfterDays: null,
          changeRequestState,
        }),
      ).toBe(false);
      expect(
        effectiveSettled(boundary, {
          now: NOW,
          autoSettleAfterDays: null,
          changeRequestState,
        }),
      ).toBe(false);
      expect(
        effectiveSettled(idle, {
          now: NOW,
          autoSettleAfterDays: null,
          changeRequestState,
        }),
      ).toBe(true);
    }
  });

  it("re-settles a merged-PR thread once the follow-up burst goes idle", () => {
    // Same shell, advancing clock: active while warm, settled again after
    // the idle window passes — the burst cools and the merge signal wins.
    const shell = makeShell({ activityAt: "2026-04-09T23:30:00.000Z" });
    const options = { autoSettleAfterDays: null, changeRequestState: "merged" as const };

    expect(effectiveSettled(shell, { ...options, now: NOW })).toBe(false);
    expect(effectiveSettled(shell, { ...options, now: "2026-04-10T00:30:00.001Z" })).toBe(true);
  });

  it("keeps a new turn active from queued through starting and running", () => {
    const requestedAt = "2026-04-09T12:00:00.000Z";
    const transitionNow = "2026-04-09T12:00:30.000Z";
    const base = makeShell({
      settledOverride: null,
      activityAt: STALE,
    });
    const queued: OrchestrationThreadShell = {
      ...base,
      latestUserMessageAt: requestedAt,
      latestTurn: null,
      session: null,
    };
    const starting: OrchestrationThreadShell = {
      ...queued,
      session: {
        threadId: queued.id,
        status: "starting",
        providerName: "Codex",
        runtimeMode: "full-access",
        activeTurnId: null,
        lastError: null,
        updatedAt: requestedAt,
      },
    };
    const running: OrchestrationThreadShell = {
      ...starting,
      session: {
        ...starting.session!,
        status: "running",
        activeTurnId: TurnId.make("turn-new"),
      },
    };

    for (const shell of [queued, starting, running]) {
      expect(
        effectiveSettled(shell, {
          now: transitionNow,
          autoSettleAfterDays: 3,
          changeRequestState: "merged",
        }),
      ).toBe(false);
    }
  });

  it("never settles a starting session, even with a settled override", () => {
    const shell = makeShell({
      settledOverride: "settled",
      activityAt: STALE,
      sessionStatus: "starting",
    });
    expect(
      effectiveSettled(shell, {
        now: NOW,
        autoSettleAfterDays: 3,
        changeRequestState: "merged",
      }),
    ).toBe(false);
  });

  it("uses a strict inactivity boundary and honors a null threshold", () => {
    const boundary = makeShell({
      activityAt: "2026-04-07T00:00:00.000Z",
    });
    const stale = makeShell({ activityAt: STALE });

    expect(effectiveSettled(boundary, { now: NOW, autoSettleAfterDays: 3 })).toBe(false);
    expect(effectiveSettled(stale, { now: NOW, autoSettleAfterDays: null })).toBe(false);
  });
});

describe("hasQueuedTurnStart", () => {
  const QUEUED_AT = "2026-04-09T12:00:00.000Z";
  // Within the adoption grace window of the queued message.
  const JUST_AFTER = { now: "2026-04-09T12:00:30.000Z" };

  it("flags a user message no turn has picked up, within the grace window", () => {
    const noTurn = { latestUserMessageAt: QUEUED_AT, latestTurn: null, session: null };
    expect(hasQueuedTurnStart(noTurn, JUST_AFTER)).toBe(true);

    const staleTurn = {
      ...makeShell({ activityAt: FRESH }),
      latestUserMessageAt: QUEUED_AT,
    };
    expect(hasQueuedTurnStart(staleTurn, JUST_AFTER)).toBe(true);
  });

  it("expires after the grace window: an unadopted message is a failed start, not queued work", () => {
    const noTurn = { latestUserMessageAt: QUEUED_AT, latestTurn: null, session: null };
    expect(hasQueuedTurnStart(noTurn, { now: "2026-04-09T12:03:00.000Z" })).toBe(false);
    // Historical shells (e.g. from servers that never carried latestTurn)
    // must never read as queued.
    expect(hasQueuedTurnStart(noTurn, { now: NOW })).toBe(false);
  });

  it("clears once a turn adopts the message or the start fails", () => {
    const adopted = {
      ...makeShell({ activityAt: QUEUED_AT }),
      latestUserMessageAt: QUEUED_AT,
    };
    expect(hasQueuedTurnStart(adopted, JUST_AFTER)).toBe(false);

    const failed = makeShell({ activityAt: FRESH });
    const failedShell = {
      ...failed,
      latestUserMessageAt: QUEUED_AT,
      session: {
        threadId: failed.id,
        status: "error" as const,
        providerName: "Codex",
        runtimeMode: "full-access" as const,
        activeTurnId: null,
        lastError: "boom",
        updatedAt: NOW,
      },
    };
    expect(hasQueuedTurnStart(failedShell, JUST_AFTER)).toBe(false);
  });

  it("is quiet without user messages", () => {
    expect(hasQueuedTurnStart(makeShell({ activityAt: FRESH }), JUST_AFTER)).toBe(false);
  });

  it("bounds the grace window in both directions: a future-stamped message is skew, not queued work", () => {
    // Message timestamps originate on other devices; a clock an hour ahead
    // must not hold the queued state for the whole skew.
    const skewed = {
      latestUserMessageAt: "2026-04-09T13:00:00.000Z",
      latestTurn: null,
      session: null,
    };
    expect(hasQueuedTurnStart(skewed, { now: "2026-04-09T12:00:00.000Z" })).toBe(false);
    // A small negative age (within the grace window) still reads as queued.
    const slightlyAhead = {
      latestUserMessageAt: "2026-04-09T12:00:30.000Z",
      latestTurn: null,
      session: null,
    };
    expect(hasQueuedTurnStart(slightlyAhead, { now: "2026-04-09T12:00:00.000Z" })).toBe(true);
  });
});

describe("canSettle", () => {
  it("blocks every state effectiveSettled refuses to classify as settled", () => {
    expect(canSettle(makeShell({ activityAt: FRESH }), { now: NOW })).toBe(true);
    expect(
      canSettle(makeShell({ activityAt: FRESH, sessionStatus: "starting" }), { now: NOW }),
    ).toBe(false);
    expect(
      canSettle(makeShell({ activityAt: FRESH, sessionStatus: "running" }), { now: NOW }),
    ).toBe(false);
    expect(canSettle(makeShell({ activityAt: FRESH, pending: "approval" }), { now: NOW })).toBe(
      false,
    );
    expect(canSettle(makeShell({ activityAt: FRESH, pending: "user-input" }), { now: NOW })).toBe(
      false,
    );
  });

  it("blocks settling a queued turn start, only within the grace window", () => {
    const queued = {
      ...makeShell({ activityAt: FRESH }),
      latestUserMessageAt: "2026-04-09T12:00:00.000Z",
    };
    const justAfter = "2026-04-09T12:00:30.000Z";
    expect(canSettle(queued, { now: justAfter })).toBe(false);
    // effectiveSettled must agree: queued work never auto-settles either,
    // even with a merged PR.
    expect(
      effectiveSettled(queued, {
        now: justAfter,
        autoSettleAfterDays: 3,
        changeRequestState: "merged",
      }),
    ).toBe(false);
    // Past the window the message is a failed/stale start: settleable again.
    expect(canSettle(queued, { now: NOW })).toBe(true);
  });

  it("lets a server-accepted settle overrule the clock-derived queued blocker", () => {
    // The settle action ran with wall-clock `now` (past the grace window);
    // the list partition re-evaluates with a minute-floored `now` that is
    // still INSIDE the window. settledAt >= message time proves the server
    // already adjudicated this exact message, so the row must not snap back
    // to active until the coarser clock catches up.
    const messageAt = "2026-04-09T12:00:00.000Z";
    const flooredNow = "2026-04-09T12:01:00.000Z";
    const base = makeShell({ settledOverride: "settled", activityAt: null });
    const settledAfterMessage = {
      ...base,
      latestUserMessageAt: messageAt,
      settledAt: "2026-04-09T12:02:10.000Z",
    };
    expect(hasQueuedTurnStart(settledAfterMessage, { now: flooredNow })).toBe(true);
    expect(effectiveSettled(settledAfterMessage, { now: flooredNow, autoSettleAfterDays: 3 })).toBe(
      true,
    );

    // A message NEWER than settledAt is genuinely new work: still blocked
    // until the server's auto-unsettle lands.
    const messageAfterSettle = {
      ...base,
      latestUserMessageAt: "2026-04-09T12:03:00.000Z",
      settledAt: "2026-04-09T12:02:10.000Z",
    };
    expect(
      effectiveSettled(messageAfterSettle, {
        now: "2026-04-09T12:03:30.000Z",
        autoSettleAfterDays: 3,
      }),
    ).toBe(false);
  });

  it("agrees with effectiveSettled's blockers for explicitly settled shells", () => {
    // Anything canSettle rejects must render as active even when the user
    // settled it earlier.
    const blocked = makeShell({
      settledOverride: "settled",
      activityAt: FRESH,
      pending: "user-input",
    });
    expect(canSettle(blocked, { now: NOW })).toBe(false);
    expect(effectiveSettled(blocked, { now: NOW, autoSettleAfterDays: 3 })).toBe(false);
  });
});
