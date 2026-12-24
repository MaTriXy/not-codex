import { missingWorkspaceMessage } from "@notcodex/shared/path";
import { workspaceRecoveryInput, workspaceRecoveryState } from "./filesystem.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  CheckpointRef,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  RunId,
  TurnId,
} from "@notcodex/contracts";
import type { OrchestrationThread } from "@notcodex/contracts";

import {
  threadDeliveryControls,
  waitingQueueControls,
  waitingRunContent,
  workspaceDestinations,
  workspaceMoveInput,
  workspaceRepairInput,
} from "./threads.ts";
import { applyThreadDetailEvent } from "./threadReducer.ts";

const baseEventFields = {
  eventId: EventId.make("event-1"),
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
} as const;

const baseThread: OrchestrationThread = {
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Test Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  deletedAt: null,
  messages: [],
  proposedPlans: [],
  activities: [],
  checkpoints: [],
  session: null,
};

describe("applyThreadDetailEvent", () => {
  it("shows merge-back context until a provider turn runs", () => {
    const common = {
      ...baseEventFields,
      occurredAt: baseThread.createdAt,
      aggregateKind: "thread",
      aggregateId: baseThread.id,
    } as const;
    const source = ThreadId.make("source");
    const staged = applyThreadDetailEvent(baseThread, {
      ...common,
      sequence: 1,
      type: "thread.activity-appended",
      payload: {
        threadId: baseThread.id,
        mergeBack: { threadId: source, turnId: TurnId.make("selected") },
        activity: {
          id: common.eventId,
          tone: "info",
          kind: "context.merge-back",
          summary: "Selected",
          payload: {},
          turnId: null,
          createdAt: common.occurredAt,
        },
      },
    });
    if (staged.kind !== "updated") throw new Error("Missing merge-back event");
    expect(staged.thread.pendingMergeBackFrom).toBe(source);
    const session = {
      threadId: baseThread.id,
      providerName: "codex",
      runtimeMode: "full-access",
      lastError: null,
      updatedAt: common.occurredAt,
    } as const;
    for (const status of ["starting", "error", "running"] as const) {
      const next = applyThreadDetailEvent(staged.thread, {
        ...common,
        sequence: 2,
        type: "thread.session-set",
        payload: {
          threadId: baseThread.id,
          session: {
            ...session,
            status,
            activeTurnId: status === "running" ? TurnId.make("next") : null,
          },
        },
      });
      if (next.kind !== "updated") throw new Error("Missing session update");
      expect(next.thread.pendingMergeBackFrom).toBe(status === "running" ? undefined : source);
    }
  });

  it("keeps native Codex continuation separate from sending an undelivered message", () => {
    const runId = RunId.make("native");
    const common = {
      ...baseEventFields,
      sequence: 1,
      occurredAt: baseThread.createdAt,
      aggregateKind: "thread",
      aggregateId: baseThread.id,
    } as const;
    const result = applyThreadDetailEvent(baseThread, {
      ...common,
      type: "thread.session-set",
      payload: {
        threadId: baseThread.id,
        nativeResumeRunId: runId,
        session: {
          threadId: baseThread.id,
          status: "interrupted",
          providerName: "codex",
          activeTurnId: null,
          runtimeMode: "full-access",
          lastError: null,
          updatedAt: baseThread.createdAt,
        },
      },
    });
    if (result.kind !== "updated") throw Error("expected interruption");
    const sent: unknown[] = [];
    const send = (cmd: unknown) => {
      sent.push(cmd);
    };
    const caps = { resumeInterruptedCodex: true, resumeUnsentRun: true };
    expect(
      threadDeliveryControls(result.thread, { resumeUnsentRun: true }, send).resumeInterrupted,
    ).toBeUndefined();
    expect(
      threadDeliveryControls(result.thread, caps, send, true).resumeInterrupted,
    ).toBeUndefined();
    const controls = threadDeliveryControls(result.thread, caps, send);
    expect(controls.resumeUnsentRun).toBeUndefined();
    expect(controls.resumeInterrupted?.label).toBe("Resume Codex");
    const claude = {
      ...result.thread,
      session: {
        ...result.thread.session!,
        providerName: "claudeAgent",
        status: "stopped" as const,
      },
    };
    expect(threadDeliveryControls(claude, caps, send).resumeInterrupted).toBeUndefined();
    expect(
      threadDeliveryControls(claude, { resumeInterruptedClaude: true }, send).resumeInterrupted
        ?.label,
    ).toBe("Resume Claude");
    const openCode = { ...claude, session: { ...claude.session, providerName: "opencode" } };
    expect(threadDeliveryControls(openCode, caps, send).resumeInterrupted).toBeUndefined();
    expect(
      threadDeliveryControls(openCode, { resumeInterruptedOpenCode: true }, send).resumeInterrupted
        ?.label,
    ).toBe("Resume OpenCode");
    controls.resumeInterrupted?.run();
    expect(sent).toEqual([{ type: "run.resume", native: true, threadId: baseThread.id, runId }]);
    const moved = applyThreadDetailEvent(result.thread, {
      ...common,
      sequence: 2,
      type: "thread.meta-updated",
      payload: { threadId: baseThread.id, worktreePath: "/new", updatedAt: baseThread.createdAt },
    });
    if (moved.kind !== "updated") throw Error("missing workspace update");
    expect(moved.thread.nativeResumeRunId).toBeUndefined();
  });

  it("offers resume for an unsent workspace request only after repair on supported servers", () => {
    const runId = RunId.make("unsent");
    const common = {
      ...baseEventFields,
      sequence: 2,
      occurredAt: baseThread.createdAt,
      aggregateKind: "thread",
      aggregateId: baseThread.id,
    } as const;
    const failed = applyThreadDetailEvent(baseThread, {
      ...common,
      type: "thread.session-set",
      payload: {
        threadId: baseThread.id,
        resumableRunId: runId,
        session: {
          threadId: baseThread.id,
          status: "error",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: "directory missing",
          updatedAt: baseThread.createdAt,
        },
      },
    });
    if (failed.kind !== "updated") throw Error("missing unsent request");
    const sent: unknown[] = [];
    const dispatch = (input: unknown) => {
      sent.push(input);
    };
    const caps = { resumeUnsentRun: true };
    expect(threadDeliveryControls(failed.thread, {}, dispatch).resumeUnsentRun).toBeUndefined();
    expect(
      threadDeliveryControls(failed.thread, caps, dispatch, true).resumeUnsentRun,
    ).toBeUndefined();
    const repaired = applyThreadDetailEvent(failed.thread, {
      ...common,
      sequence: 3,
      type: "thread.meta-updated",
      payload: { threadId: baseThread.id, worktreePath: null, updatedAt: baseThread.createdAt },
    });
    if (repaired.kind !== "updated") throw Error("missing update");
    expect(
      threadDeliveryControls(
        { ...repaired.thread, archivedAt: baseThread.createdAt },
        caps,
        dispatch,
      ).resumeUnsentRun,
    ).toBeUndefined();
    threadDeliveryControls(repaired.thread, caps, dispatch).resumeUnsentRun?.();
    expect(sent).toEqual([{ type: "run.resume", threadId: baseThread.id, runId }]);
    const neighbor = {
      runId: RunId.make("later"),
      messageId: MessageId.make("second"),
      queueHeld: true,
    };
    const resumed = applyThreadDetailEvent(
      { ...repaired.thread, waitingRuns: [neighbor] },
      {
        ...common,
        sequence: 4,
        type: "thread.turn-start-requested",
        payload: {
          threadId: baseThread.id,
          manualContinuationOfRunId: runId,
          messageId: MessageId.make("first"),
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt: baseThread.createdAt,
        },
      },
    );
    if (resumed.kind !== "updated") throw Error("missing resume");
    expect(resumed.thread.resumableRunId).toBeUndefined();
    expect(resumed.thread.waitingRuns).toEqual([{ ...neighbor, queueHeld: false }]);
  });

  it("offers setup retry without neighbors only on capable servers and releases held neighbors on replay", () => {
    const runId = RunId.make("setup");
    const common = {
      ...baseEventFields,
      sequence: 2,
      occurredAt: baseThread.createdAt,
      aggregateKind: "thread",
      aggregateId: baseThread.id,
    } as const;
    const failed = applyThreadDetailEvent(baseThread, {
      ...common,
      type: "thread.session-set",
      payload: {
        threadId: baseThread.id,
        holdQueue: true,
        failedPreparationRunId: runId,
        session: {
          threadId: baseThread.id,
          status: "error",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: "worktree failed",
          updatedAt: baseThread.createdAt,
        },
      },
    });
    if (failed.kind !== "updated") throw new Error("Expected failure");
    const commands: unknown[] = [];
    const send = (input: unknown) => {
      commands.push(input);
    };
    expect(threadDeliveryControls(failed.thread, {}, send).retryPreparation).toBeUndefined();
    threadDeliveryControls(
      failed.thread,
      { preparedRunRetry: true },
      send,
      true,
    ).retryPreparation?.();
    expect(commands).toEqual([{ type: "prepared-run.retry", threadId: baseThread.id, runId }]);
    const neighbor = {
      runId: RunId.make("later"),
      messageId: MessageId.make("second"),
      queueHeld: true,
    };
    const retried = applyThreadDetailEvent(
      { ...failed.thread, waitingRuns: [neighbor] },
      {
        ...common,
        sequence: 3,
        type: "thread.turn-start-requested",
        payload: {
          threadId: baseThread.id,
          preparationRetry: true,
          releasedRunId: runId,
          messageId: MessageId.make("first"),
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt: baseThread.createdAt,
        },
      },
    );
    if (retried.kind !== "updated") throw new Error("Expected retry");
    expect(retried.thread.failedPreparationRunId).toBeUndefined();
    expect(retried.thread.waitingRuns).toEqual([{ ...neighbor, queueHeld: false }]);
  });

  it("tracks the ordered queue without changing the live turn or its settings", () => {
    const event = {
      ...baseEventFields,
      sequence: 1,
      occurredAt: baseThread.createdAt,
      aggregateKind: "thread",
      aggregateId: baseThread.id,
    } as const;
    const payload = {
      threadId: baseThread.id,
      messageId: MessageId.make("a"),
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt: baseThread.createdAt,
    } as const;
    const first = {
      ...event,
      type: "thread.turn-start-requested",
      payload: { ...payload, queueAfterActive: true },
    } as const;
    const a = applyThreadDetailEvent(baseThread, first);
    if (a.kind !== "updated") throw new Error("Missing first message");
    expect(a.thread.runtimeMode).toBe(baseThread.runtimeMode);
    const fresh = applyThreadDetailEvent(baseThread, {
      ...first,
      payload: { ...first.payload, freshContext: true },
    });
    if (fresh.kind !== "updated") throw new Error("Missing fresh message");
    const messages = [
      {
        id: payload.messageId,
        role: "user" as const,
        text: "hello",
        streaming: false,
        turnId: null,
        createdAt: baseThread.createdAt,
        updatedAt: baseThread.updatedAt,
      },
    ];
    expect(
      waitingRunContent(a.thread.waitingRuns!, messages).get(payload.messageId)?.steerable,
    ).toBe(true);
    expect(
      waitingRunContent(fresh.thread.waitingRuns!, messages).get(payload.messageId)?.steerable,
    ).toBe(false);
    expect(applyThreadDetailEvent(a.thread, first).kind).toBe("unchanged");
    const b = applyThreadDetailEvent(a.thread, {
      ...first,
      sequence: 2,
      eventId: EventId.make("second"),
      payload: { ...first.payload, messageId: MessageId.make("b") },
    });
    if (b.kind !== "updated") throw new Error("Missing second message");
    expect(b.thread.waitingRuns).toEqual([
      { runId: "event-1", messageId: "a" },
      { runId: "second", messageId: "b" },
    ]);
    const promoted = applyThreadDetailEvent(b.thread, {
      ...event,
      type: "thread.message-sent",
      payload: {
        threadId: baseThread.id,
        messageId: payload.messageId,
        role: "user",
        text: "early",
        turnId: TurnId.make("active"),
        steerTargetRunId: RunId.make("original"),
        streaming: false,
        createdAt: event.occurredAt,
        updatedAt: event.occurredAt,
      },
    });
    expect(promoted).toMatchObject({
      thread: { waitingRuns: [{ runId: "second", messageId: "b" }] },
    });
    const reordered = applyThreadDetailEvent(b.thread, {
      ...event,
      sequence: 3,
      type: "thread.meta-updated",
      payload: {
        threadId: baseThread.id,
        updatedAt: baseThread.createdAt,
        queueMove: { runId: RunId.make("second"), beforeRunId: RunId.make("event-1") },
      },
    });
    expect(reordered).toMatchObject({
      thread: { waitingRuns: [{ runId: "second" }, { runId: "event-1" }] },
    });
    const interrupt = {
      ...event,
      type: "thread.turn-interrupt-requested",
      payload: { threadId: baseThread.id, createdAt: baseThread.createdAt },
    } as const;
    expect(
      applyThreadDetailEvent(b.thread, {
        ...interrupt,
        payload: { ...interrupt.payload, turnId: TurnId.make("active") },
      }).kind,
    ).toBe("unchanged");
    expect(applyThreadDetailEvent(b.thread, interrupt)).toMatchObject({
      thread: { waitingRuns: [] },
    });
    const held = applyThreadDetailEvent(b.thread, {
      ...interrupt,
      payload: { ...interrupt.payload, turnId: TurnId.make("active"), holdQueue: true },
    });
    if (held.kind !== "updated") throw new Error("Expected queue hold");
    expect(held.thread.waitingRuns).toMatchObject([{ queueHeld: true }, { queueHeld: true }]);
    const resumed = applyThreadDetailEvent(held.thread, {
      ...event,
      type: "thread.meta-updated",
      payload: {
        threadId: baseThread.id,
        updatedAt: baseThread.createdAt,
        queueRelease: { runId: RunId.make("second") },
      },
    });
    expect(resumed).toMatchObject({
      thread: {
        waitingRuns: [
          { runId: "second", queueHeld: false },
          { runId: "event-1", queueHeld: false },
        ],
      },
    });
    expect(
      applyThreadDetailEvent(b.thread, {
        ...interrupt,
        payload: {
          ...interrupt.payload,
          runId: RunId.make("preparing"),
          queuedMessageId: MessageId.make("preparing"),
          holdQueue: true,
        },
      }),
    ).toMatchObject({ thread: { waitingRuns: [{ queueHeld: true }, { queueHeld: true }] } });
    const cancelled = applyThreadDetailEvent(b.thread, {
      ...interrupt,
      payload: {
        ...interrupt.payload,
        queuedMessageId: MessageId.make("b"),
        runId: RunId.make("second"),
      },
    });
    if (cancelled.kind !== "updated") throw new Error("Expected a cancellation");
    expect(cancelled.thread.waitingRuns).toEqual(a.thread.waitingRuns);
    expect(
      applyThreadDetailEvent(cancelled.thread, {
        ...first,
        payload: { ...payload, releasedRunId: RunId.make("event-1") },
      }),
    ).toMatchObject({ thread: { waitingRuns: [], runtimeMode: "approval-required" } });
    expect(
      applyThreadDetailEvent(b.thread, {
        ...event,
        type: "thread.session-stop-requested",
        payload: interrupt.payload,
      }),
    ).toMatchObject({ thread: { waitingRuns: [] } });
  });
  describe("project events", () => {
    it("returns unchanged for project.created", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 1,
        occurredAt: "2026-04-01T01:00:00.000Z",
        aggregateKind: "project",
        aggregateId: ProjectId.make("project-1"),
        type: "project.created",
        payload: {
          projectId: ProjectId.make("project-1"),
          title: "Not Codex",
          workspaceRoot: "/repo",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-04-01T01:00:00.000Z",
          updatedAt: "2026-04-01T01:00:00.000Z",
          deletedAt: null,
        },
      } as any);
      expect(result.kind).toBe("unchanged");
    });
  });

  describe("thread.created", () => {
    it("creates a fresh thread", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 1,
        occurredAt: "2026-04-01T01:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-2"),
        type: "thread.created",
        payload: {
          threadId: ThreadId.make("thread-2"),
          projectId: ProjectId.make("project-1"),
          title: "New Thread",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "main",
          worktreePath: null,
          createdAt: "2026-04-01T01:00:00.000Z",
          updatedAt: "2026-04-01T01:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.id).toBe("thread-2");
        expect(result.thread.title).toBe("New Thread");
        expect(result.thread.branch).toBe("main");
        expect(result.thread.messages).toEqual([]);
        expect(result.thread.session).toBeNull();
      }
    });
  });

  describe("thread.deleted", () => {
    it("returns deleted signal", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 2,
        occurredAt: "2026-04-01T02:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.deleted",
        payload: {
          threadId: ThreadId.make("thread-1"),
          deletedAt: "2026-04-01T02:00:00.000Z",
        },
      });
      expect(result.kind).toBe("deleted");
    });
  });

  describe("thread.archived / thread.unarchived", () => {
    it("sets archivedAt and clears title regeneration", () => {
      const regeneratingThread: OrchestrationThread = {
        ...baseThread,
        titleRegeneration: {
          requestId: CommandId.make("regenerate-title"),
          startedAt: "2026-04-01T02:00:00.000Z",
        },
      };
      const result = applyThreadDetailEvent(regeneratingThread, {
        ...baseEventFields,
        sequence: 3,
        occurredAt: "2026-04-01T03:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.archived",
        payload: {
          threadId: ThreadId.make("thread-1"),
          archivedAt: "2026-04-01T03:00:00.000Z",
          updatedAt: "2026-04-01T03:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.archivedAt).toBe("2026-04-01T03:00:00.000Z");
        expect(result.thread.titleRegeneration).toBeNull();
      }
    });

    it("clears archivedAt", () => {
      const archivedThread = { ...baseThread, archivedAt: "2026-04-01T03:00:00.000Z" };
      const result = applyThreadDetailEvent(archivedThread, {
        ...baseEventFields,
        sequence: 4,
        occurredAt: "2026-04-01T04:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.unarchived",
        payload: {
          threadId: ThreadId.make("thread-1"),
          updatedAt: "2026-04-01T04:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.archivedAt).toBeNull();
      }
    });
  });

  describe("thread.settled / thread.unsettled", () => {
    it("sets the settled override and timestamp", () => {
      const settledAt = "2026-04-01T05:00:00.000Z";
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 5,
        occurredAt: settledAt,
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.settled",
        payload: {
          threadId: ThreadId.make("thread-1"),
          settledAt,
          updatedAt: settledAt,
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.settledOverride).toBe("settled");
        expect(result.thread.settledAt).toBe(settledAt);
      }
    });

    it.each([
      ["user", "active"],
      ["activity", null],
    ] as const)("unsettles for %s with override %s", (reason, settledOverride) => {
      const settledThread: OrchestrationThread = {
        ...baseThread,
        settledOverride: "settled",
        settledAt: "2026-04-01T05:00:00.000Z",
      };
      const updatedAt = "2026-04-01T06:00:00.000Z";
      const result = applyThreadDetailEvent(settledThread, {
        ...baseEventFields,
        sequence: 6,
        occurredAt: updatedAt,
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.unsettled",
        payload: {
          threadId: ThreadId.make("thread-1"),
          reason,
          updatedAt,
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.settledOverride).toBe(settledOverride);
        expect(result.thread.settledAt).toBeNull();
      }
    });
  });

  describe("thread.pinned / thread.unpinned", () => {
    it("sets pinnedAt", () => {
      const pinnedAt = "2026-04-01T05:00:00.000Z";
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 5,
        occurredAt: pinnedAt,
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.pinned",
        payload: {
          threadId: ThreadId.make("thread-1"),
          pinnedAt,
          updatedAt: pinnedAt,
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.pinnedAt).toBe(pinnedAt);
      }
    });

    it("clears pinnedAt", () => {
      const pinnedThread: OrchestrationThread = {
        ...baseThread,
        pinnedAt: "2026-04-01T05:00:00.000Z",
      };
      const updatedAt = "2026-04-01T06:00:00.000Z";
      const result = applyThreadDetailEvent(pinnedThread, {
        ...baseEventFields,
        sequence: 6,
        occurredAt: updatedAt,
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.unpinned",
        payload: {
          threadId: ThreadId.make("thread-1"),
          updatedAt,
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.pinnedAt).toBeNull();
      }
    });
  });

  describe("thread.meta-updated", () => {
    it("moves the open thread and clears the previous session while keeping its history", () => {
      const projectId = ProjectId.make("destination");
      const result = applyThreadDetailEvent(
        {
          ...baseThread,
          branch: "old",
          session: {
            threadId: baseThread.id,
            status: "ready",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: null,
            updatedAt: baseThread.createdAt,
            lastError: null,
          },
        },
        {
          ...baseEventFields,
          sequence: 2,
          occurredAt: baseThread.createdAt,
          aggregateKind: "thread",
          aggregateId: baseThread.id,
          type: "thread.meta-updated",
          payload: {
            threadId: baseThread.id,
            workspaceMove: {
              projectId,
              worktreePath: "/link",
              expectedProjectId: baseThread.projectId,
              expectedWorktreePath: null,
            },
            worktreePath: "/real",
            branch: null,
            linkedPullRequest: null,
            updatedAt: baseThread.createdAt,
          },
        },
      );
      expect(result.kind === "updated" && result.thread).toMatchObject({
        projectId,
        worktreePath: "/real",
        branch: null,
        session: null,
        providerSwitchTarget: "codex",
        messages: baseThread.messages,
      });
    });

    it("only marks explicitly requested provider transfers", () => {
      const modelSelection = { instanceId: ProviderInstanceId.make("work"), model: "new" };
      const event = {
        ...baseEventFields,
        sequence: 4,
        occurredAt: baseThread.createdAt,
        aggregateKind: "thread",
        aggregateId: baseThread.id,
        type: "thread.meta-updated",
        payload: { threadId: baseThread.id, modelSelection, updatedAt: baseThread.createdAt },
      } as const;
      const ordinary = applyThreadDetailEvent(baseThread, event);
      expect(ordinary.kind === "updated" && ordinary.thread.providerSwitchTarget).toBeUndefined();
      const result = applyThreadDetailEvent(baseThread, {
        ...event,
        payload: { ...event.payload, providerSwitch: true },
      });
      expect(result.kind === "updated" && result.thread.providerSwitchTarget).toBe("work");
    });

    it("patches title and branch", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 5,
        occurredAt: "2026-04-01T05:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.meta-updated",
        payload: {
          threadId: ThreadId.make("thread-1"),
          title: "Updated Title",
          branch: "feature/demo",
          updatedAt: "2026-04-01T05:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.title).toBe("Updated Title");
        expect(result.thread.branch).toBe("feature/demo");
        // Model selection should be unchanged since it wasn't in the payload
        expect(result.thread.modelSelection).toEqual(baseThread.modelSelection);
      }
    });

    it("sets and clears a linked pull request", () => {
      const linkedPullRequest = {
        projectId: ProjectId.make("project-1"),
        repository: "MaTriXy/not-codex",
        number: 42,
        url: "https://github.com/MaTriXy/not-codex/pull/42",
      };
      const linked = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 5,
        occurredAt: "2026-04-01T05:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.meta-updated",
        payload: {
          threadId: ThreadId.make("thread-1"),
          linkedPullRequest,
          updatedAt: "2026-04-01T05:00:00.000Z",
        },
      });

      expect(linked.kind).toBe("updated");
      if (linked.kind !== "updated") return;
      expect(linked.thread.linkedPullRequest).toEqual(linkedPullRequest);

      const cleared = applyThreadDetailEvent(linked.thread, {
        ...baseEventFields,
        sequence: 6,
        occurredAt: "2026-04-01T06:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.meta-updated",
        payload: {
          threadId: ThreadId.make("thread-1"),
          linkedPullRequest: null,
          updatedAt: "2026-04-01T06:00:00.000Z",
        },
      });

      expect(cleared.kind).toBe("updated");
      if (cleared.kind === "updated") {
        expect(cleared.thread.linkedPullRequest).toBeNull();
      }
    });
  });

  describe("thread.message-sent", () => {
    it("appends a new message", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 6,
        occurredAt: "2026-04-01T06:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-1"),
          role: "user",
          text: "Hello, world!",
          turnId: null,
          streaming: false,
          createdAt: "2026-04-01T06:00:00.000Z",
          updatedAt: "2026-04-01T06:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.messages).toHaveLength(1);
        expect(result.thread.messages[0]?.text).toBe("Hello, world!");
      }
    });

    it("appends text for streaming messages", () => {
      const threadWithMessage: OrchestrationThread = {
        ...baseThread,
        messages: [
          {
            id: MessageId.make("msg-2"),
            role: "assistant",
            text: "Hello",
            turnId: TurnId.make("turn-1"),
            streaming: true,
            createdAt: "2026-04-01T06:00:00.000Z",
            updatedAt: "2026-04-01T06:00:00.000Z",
          },
        ],
      };

      const result = applyThreadDetailEvent(threadWithMessage, {
        ...baseEventFields,
        sequence: 7,
        occurredAt: "2026-04-01T06:01:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-2"),
          role: "assistant",
          text: ", world!",
          turnId: TurnId.make("turn-1"),
          streaming: true,
          createdAt: "2026-04-01T06:00:00.000Z",
          updatedAt: "2026-04-01T06:01:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.messages).toHaveLength(1);
        expect(result.thread.messages[0]?.text).toBe("Hello, world!");
      }
    });

    it("withdraws a retried assistant draft only in its own turn", () => {
      const event = {
        ...baseEventFields,
        sequence: 8,
        occurredAt: "2026-04-01T07:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("draft"),
          role: "assistant",
          text: "Partial",
          turnId: TurnId.make("turn"),
          streaming: true,
          createdAt: "2026-04-01T07:00:00.000Z",
          updatedAt: "2026-04-01T07:00:00.000Z",
        },
      } as const;
      const draft = applyThreadDetailEvent(baseThread, event);
      if (draft.kind !== "updated") throw new Error("Missing draft");
      for (const turn of ["other", "turn"]) {
        const result = applyThreadDetailEvent(draft.thread, {
          ...event,
          sequence: 9,
          payload: {
            ...event.payload,
            text: "",
            streaming: false,
            turnId: TurnId.make(turn),
            withdrawn: true,
          },
        });
        if (result.kind !== "updated") throw new Error("Missing update");
        expect(result.thread.messages.some((m) => m.id === "draft")).toBe(turn === "other");
        expect(result.thread.latestTurn?.assistantMessageId).toBe(
          turn === "other" ? "draft" : null,
        );
      }
    });

    it("updates latestTurn for assistant messages with a turn", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 8,
        occurredAt: "2026-04-01T07:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-3"),
          role: "assistant",
          text: "Done.",
          turnId: TurnId.make("turn-1"),
          streaming: false,
          createdAt: "2026-04-01T07:00:00.000Z",
          updatedAt: "2026-04-01T07:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.latestTurn?.turnId).toBe("turn-1");
        expect(result.thread.latestTurn?.state).toBe("completed");
        expect(result.thread.latestTurn?.assistantMessageId).toBe("msg-3");
      }
    });

    it("keeps latestTurn running for interim assistant messages while the session runs the turn", () => {
      const threadWithRunningSession: OrchestrationThread = {
        ...baseThread,
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "claude",
          runtimeMode: "full-access",
          activeTurnId: TurnId.make("turn-1"),
          lastError: null,
          updatedAt: "2026-04-01T06:59:00.000Z",
        },
        latestTurn: {
          turnId: TurnId.make("turn-1"),
          state: "running",
          requestedAt: "2026-04-01T06:59:00.000Z",
          startedAt: "2026-04-01T06:59:00.000Z",
          completedAt: null,
          assistantMessageId: null,
        },
      };

      const result = applyThreadDetailEvent(threadWithRunningSession, {
        ...baseEventFields,
        sequence: 8,
        occurredAt: "2026-04-01T07:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-3"),
          role: "assistant",
          text: "Interim commentary between tool calls.",
          turnId: TurnId.make("turn-1"),
          streaming: false,
          createdAt: "2026-04-01T07:00:00.000Z",
          updatedAt: "2026-04-01T07:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.latestTurn?.state).toBe("running");
        expect(result.thread.latestTurn?.completedAt).toBeNull();
      }
    });

    it("keeps latestTurn and checkpoints references across a streaming delta", () => {
      const streamingThread: OrchestrationThread = {
        ...baseThread,
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "claude",
          runtimeMode: "full-access",
          activeTurnId: TurnId.make("turn-1"),
          lastError: null,
          updatedAt: "2026-04-01T06:59:00.000Z",
        },
        latestTurn: {
          turnId: TurnId.make("turn-1"),
          state: "running",
          requestedAt: "2026-04-01T06:59:00.000Z",
          startedAt: "2026-04-01T06:59:00.000Z",
          completedAt: null,
          assistantMessageId: MessageId.make("msg-2"),
        },
        messages: [
          {
            id: MessageId.make("msg-2"),
            role: "assistant",
            text: "Hello",
            turnId: TurnId.make("turn-1"),
            streaming: true,
            createdAt: "2026-04-01T06:00:00.000Z",
            updatedAt: "2026-04-01T06:00:00.000Z",
          },
        ],
        checkpoints: [
          {
            turnId: TurnId.make("turn-1"),
            checkpointTurnCount: 1,
            checkpointRef: CheckpointRef.make("ref-1"),
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("msg-2"),
            completedAt: "2026-04-01T06:00:30.000Z",
          },
        ],
      };

      const result = applyThreadDetailEvent(streamingThread, {
        ...baseEventFields,
        sequence: 9,
        occurredAt: "2026-04-01T07:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-2"),
          role: "assistant",
          text: ", world",
          turnId: TurnId.make("turn-1"),
          streaming: true,
          createdAt: "2026-04-01T06:00:00.000Z",
          updatedAt: "2026-04-01T07:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.messages).not.toBe(streamingThread.messages);
        expect(result.thread.messages[0]?.text).toBe("Hello, world");
        expect(result.thread.latestTurn).toBe(streamingThread.latestTurn);
        expect(result.thread.checkpoints).toBe(streamingThread.checkpoints);
      }
    });

    it("replaces latestTurn and checkpoints when the first assistant message binds the turn", () => {
      const unboundThread: OrchestrationThread = {
        ...baseThread,
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "claude",
          runtimeMode: "full-access",
          activeTurnId: TurnId.make("turn-1"),
          lastError: null,
          updatedAt: "2026-04-01T06:59:00.000Z",
        },
        latestTurn: {
          turnId: TurnId.make("turn-1"),
          state: "running",
          requestedAt: "2026-04-01T06:59:00.000Z",
          startedAt: "2026-04-01T06:59:00.000Z",
          completedAt: null,
          assistantMessageId: null,
        },
        checkpoints: [
          {
            turnId: TurnId.make("turn-1"),
            checkpointTurnCount: 1,
            checkpointRef: CheckpointRef.make("ref-1"),
            status: "ready",
            files: [],
            assistantMessageId: null,
            completedAt: "2026-04-01T06:59:30.000Z",
          },
        ],
      };

      const result = applyThreadDetailEvent(unboundThread, {
        ...baseEventFields,
        sequence: 9,
        occurredAt: "2026-04-01T07:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.message-sent",
        payload: {
          threadId: ThreadId.make("thread-1"),
          messageId: MessageId.make("msg-2"),
          role: "assistant",
          text: "Hello",
          turnId: TurnId.make("turn-1"),
          streaming: true,
          createdAt: "2026-04-01T07:00:00.000Z",
          updatedAt: "2026-04-01T07:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.latestTurn).not.toBe(unboundThread.latestTurn);
        expect(result.thread.latestTurn?.assistantMessageId).toBe("msg-2");
        expect(result.thread.checkpoints).not.toBe(unboundThread.checkpoints);
        expect(result.thread.checkpoints[0]?.assistantMessageId).toBe("msg-2");
      }
    });
  });

  describe("thread.session-set", () => {
    it.each([true, false])("uses the server hold decision on provider errors (%s)", (holdQueue) => {
      const waiting = { runId: RunId.make("queued"), messageId: MessageId.make("waiting") };
      const result = applyThreadDetailEvent(
        { ...baseThread, waitingRuns: [waiting] },
        {
          ...baseEventFields,
          sequence: 2,
          occurredAt: baseThread.createdAt,
          aggregateKind: "thread",
          aggregateId: baseThread.id,
          type: "thread.session-set",
          payload: {
            threadId: baseThread.id,
            ...(holdQueue ? { holdQueue: true } : {}),
            session: {
              threadId: baseThread.id,
              status: "error",
              providerName: "codex",
              runtimeMode: "full-access",
              activeTurnId: null,
              lastError: "Usage limit reached",
              updatedAt: baseThread.createdAt,
            },
          },
        },
      );
      if (result.kind !== "updated") throw new Error("Missing session");
      expect(result.thread.waitingRuns).toEqual([
        holdQueue ? { ...waiting, queueHeld: true } : waiting,
      ]);
    });

    it("settles a running latestTurn when the session leaves the running status", () => {
      const threadWithRunningTurn: OrchestrationThread = {
        ...baseThread,
        latestTurn: {
          turnId: TurnId.make("turn-1"),
          state: "running",
          requestedAt: "2026-04-01T07:00:00.000Z",
          startedAt: "2026-04-01T07:00:00.000Z",
          completedAt: null,
          assistantMessageId: MessageId.make("msg-3"),
        },
      };

      const result = applyThreadDetailEvent(threadWithRunningTurn, {
        ...baseEventFields,
        sequence: 9,
        occurredAt: "2026-04-01T08:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.session-set",
        payload: {
          threadId: ThreadId.make("thread-1"),
          session: {
            threadId: ThreadId.make("thread-1"),
            status: "ready",
            providerName: "claude",
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: "2026-04-01T08:00:00.000Z",
          },
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.latestTurn?.state).toBe("completed");
        expect(result.thread.latestTurn?.completedAt).toBe("2026-04-01T08:00:00.000Z");
      }
    });

    it("updates session and latestTurn for a running session", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 9,
        occurredAt: "2026-04-01T08:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.session-set",
        payload: {
          threadId: ThreadId.make("thread-1"),
          session: {
            threadId: ThreadId.make("thread-1"),
            status: "running",
            providerName: "codex",
            runtimeMode: "full-access",
            activeTurnId: TurnId.make("turn-1"),
            lastError: null,
            updatedAt: "2026-04-01T08:00:00.000Z",
          },
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.session?.status).toBe("running");
        expect(result.thread.latestTurn?.turnId).toBe("turn-1");
        expect(result.thread.latestTurn?.state).toBe("running");
      }
    });
  });

  describe("thread.session-stop-requested", () => {
    it("marks session as stopped", () => {
      const threadWithSession: OrchestrationThread = {
        ...baseThread,
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: TurnId.make("turn-1"),
          lastError: null,
          updatedAt: "2026-04-01T08:00:00.000Z",
        },
      };

      const result = applyThreadDetailEvent(threadWithSession, {
        ...baseEventFields,
        sequence: 10,
        occurredAt: "2026-04-01T09:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.session-stop-requested",
        payload: {
          threadId: ThreadId.make("thread-1"),
          createdAt: "2026-04-01T09:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.session?.status).toBe("stopped");
        expect(result.thread.session?.activeTurnId).toBeNull();
      }
    });

    it("returns unchanged when no session exists", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 10,
        occurredAt: "2026-04-01T09:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.session-stop-requested",
        payload: {
          threadId: ThreadId.make("thread-1"),
          createdAt: "2026-04-01T09:00:00.000Z",
        },
      });
      expect(result.kind).toBe("unchanged");
    });
  });

  describe("thread.proposed-plan-upserted", () => {
    it("adds a proposed plan", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 11,
        occurredAt: "2026-04-01T10:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.proposed-plan-upserted",
        payload: {
          threadId: ThreadId.make("thread-1"),
          proposedPlan: {
            id: "plan-1",
            turnId: TurnId.make("turn-1"),
            planMarkdown: "## Plan\n- Do stuff",
            implementedAt: null,
            implementationThreadId: null,
            createdAt: "2026-04-01T10:00:00.000Z",
            updatedAt: "2026-04-01T10:00:00.000Z",
          },
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.proposedPlans).toHaveLength(1);
        expect(result.thread.proposedPlans[0]?.id).toBe("plan-1");
      }
    });
  });

  describe("thread.activity-appended", () => {
    it("adds an activity", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 12,
        occurredAt: "2026-04-01T11:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.activity-appended",
        payload: {
          threadId: ThreadId.make("thread-1"),
          activity: {
            id: EventId.make("activity-1"),
            tone: "tool",
            kind: "file-edit",
            summary: "Edited src/index.ts",
            payload: {},
            turnId: TurnId.make("turn-1"),
            createdAt: "2026-04-01T11:00:00.000Z",
          },
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.activities).toHaveLength(1);
        expect(result.thread.activities[0]?.kind).toBe("file-edit");
      }
    });

    it("preserves the complete activity history when live events arrive", () => {
      const existingActivities = Array.from({ length: 129 }, (_, index) => ({
        id: EventId.make(`activity-${index}`),
        tone: "tool" as const,
        kind: "command",
        summary: `Ran command ${index}`,
        payload: {},
        turnId: TurnId.make("turn-1"),
        sequence: index,
        createdAt: "2026-04-01T11:00:00.000Z",
      }));
      const result = applyThreadDetailEvent(
        { ...baseThread, activities: existingActivities },
        {
          ...baseEventFields,
          sequence: 130,
          occurredAt: "2026-04-01T11:01:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: {
              id: EventId.make("activity-129"),
              tone: "tool",
              kind: "command",
              summary: "Ran command 129",
              payload: {},
              turnId: TurnId.make("turn-1"),
              sequence: 129,
              createdAt: "2026-04-01T11:01:00.000Z",
            },
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.activities).toHaveLength(130);
        expect(result.thread.activities[0]?.id).toBe("activity-0");
      }
    });

    it("re-sorts when an activity arrives out of order", () => {
      const makeActivity = (id: string, sequence: number) => ({
        id: EventId.make(id),
        tone: "tool" as const,
        kind: "command",
        summary: `Ran command ${sequence}`,
        payload: {},
        turnId: TurnId.make("turn-1"),
        sequence,
        createdAt: "2026-04-01T11:00:00.000Z",
      });
      const result = applyThreadDetailEvent(
        {
          ...baseThread,
          activities: [makeActivity("activity-a", 1), makeActivity("activity-c", 3)],
        },
        {
          ...baseEventFields,
          sequence: 131,
          occurredAt: "2026-04-01T11:01:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: makeActivity("activity-b", 2),
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.activities.map((activity) => activity.id)).toEqual([
          "activity-a",
          "activity-b",
          "activity-c",
        ]);
      }
    });

    it("repairs snapshot ordering before fast-path appends engage", () => {
      const makeActivity = (id: string, sequence: number | null) => ({
        id: EventId.make(id),
        tone: "tool" as const,
        kind: "command",
        summary: `Ran ${id}`,
        payload: {},
        turnId: TurnId.make("turn-1"),
        ...(sequence === null ? {} : { sequence }),
        createdAt: "2026-04-01T11:00:00.000Z",
      });
      // Snapshot loads deliver null-sequence rows first (DB order), which
      // activityOrder sorts last; an in-order live append must not freeze
      // that prefix.
      const result = applyThreadDetailEvent(
        {
          ...baseThread,
          activities: [makeActivity("activity-null", null), makeActivity("activity-a", 1)],
        },
        {
          ...baseEventFields,
          sequence: 135,
          occurredAt: "2026-04-01T11:01:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: makeActivity("activity-b", 2),
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.activities.map((activity) => activity.id)).toEqual([
          "activity-a",
          "activity-b",
          "activity-null",
        ]);
      }
    });

    it("dedupes a re-delivery arriving right after an in-order append", () => {
      const makeActivity = (id: string, sequence: number, summary: string) => ({
        id: EventId.make(id),
        tone: "tool" as const,
        kind: "command",
        summary,
        payload: {},
        turnId: TurnId.make("turn-1"),
        sequence,
        createdAt: "2026-04-01T11:00:00.000Z",
      });
      const makeEvent = (sequence: number, activity: ReturnType<typeof makeActivity>) =>
        ({
          ...baseEventFields,
          sequence,
          occurredAt: "2026-04-01T11:01:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: { threadId: ThreadId.make("thread-1"), activity },
        }) as const;
      const first = applyThreadDetailEvent(
        { ...baseThread, activities: [makeActivity("activity-a", 1, "first")] },
        makeEvent(133, makeActivity("activity-b", 2, "second")),
      );
      expect(first.kind).toBe("updated");
      if (first.kind !== "updated") {
        return;
      }
      const second = applyThreadDetailEvent(
        first.thread,
        makeEvent(134, makeActivity("activity-c", 3, "third")),
      );
      expect(second.kind).toBe("updated");
      if (second.kind !== "updated") {
        return;
      }
      const third = applyThreadDetailEvent(
        second.thread,
        makeEvent(135, makeActivity("activity-c", 4, "third (redelivered)")),
      );
      expect(third.kind).toBe("updated");
      if (third.kind === "updated") {
        expect(third.thread.activities.map((activity) => activity.id)).toEqual([
          "activity-a",
          "activity-b",
          "activity-c",
        ]);
        expect(third.thread.activities[2]?.summary).toBe("third (redelivered)");
      }
    });

    it("replaces a re-delivered activity instead of duplicating it", () => {
      const makeActivity = (id: string, sequence: number, summary: string) => ({
        id: EventId.make(id),
        tone: "tool" as const,
        kind: "command",
        summary,
        payload: {},
        turnId: TurnId.make("turn-1"),
        sequence,
        createdAt: "2026-04-01T11:00:00.000Z",
      });
      const result = applyThreadDetailEvent(
        {
          ...baseThread,
          activities: [
            makeActivity("activity-a", 1, "first"),
            makeActivity("activity-b", 2, "second"),
          ],
        },
        {
          ...baseEventFields,
          sequence: 132,
          occurredAt: "2026-04-01T11:01:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: makeActivity("activity-b", 2, "second (redelivered)"),
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.activities.map((activity) => activity.id)).toEqual([
          "activity-a",
          "activity-b",
        ]);
        expect(result.thread.activities[1]?.summary).toBe("second (redelivered)");
      }
    });

    it("replaces earlier resolvable context-window updates for the same turn", () => {
      const contextWindowActivity = (id: string, sequence: number, usedTokens: unknown) => ({
        id: EventId.make(id),
        tone: "info" as const,
        kind: "context-window.updated",
        summary: "Context window updated",
        payload: { usedTokens },
        turnId: TurnId.make("turn-1"),
        sequence,
        createdAt: "2026-04-01T11:00:00.000Z",
      });
      const otherTurnActivity = contextWindowActivity("activity-other-turn", 2, 500);
      const existingActivities = [
        contextWindowActivity("activity-cw-1", 1, 1_000),
        { ...otherTurnActivity, turnId: TurnId.make("turn-0") },
        // Malformed row (no usedTokens): must survive, and must not be
        // treated as the latest value by consumers.
        contextWindowActivity("activity-cw-malformed", 3, undefined),
        contextWindowActivity("activity-cw-2", 4, 2_000),
      ];

      const result = applyThreadDetailEvent(
        { ...baseThread, activities: existingActivities },
        {
          ...baseEventFields,
          sequence: 20,
          occurredAt: "2026-04-01T11:02:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: contextWindowActivity("activity-cw-3", 5, 3_000),
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        const ids = result.thread.activities.map((activity) => activity.id);
        // Same-turn resolvable rows collapse to the newest; the other turn's
        // row and the malformed row are untouched.
        expect(ids).toEqual(["activity-other-turn", "activity-cw-malformed", "activity-cw-3"]);
      }
    });

    it("does not collapse context-window history for a malformed update", () => {
      const resolvable = {
        id: EventId.make("activity-cw-resolvable"),
        tone: "info" as const,
        kind: "context-window.updated",
        summary: "Context window updated",
        payload: { usedTokens: 1_000 },
        turnId: TurnId.make("turn-1"),
        sequence: 1,
        createdAt: "2026-04-01T11:00:00.000Z",
      };

      const result = applyThreadDetailEvent(
        { ...baseThread, activities: [resolvable] },
        {
          ...baseEventFields,
          sequence: 21,
          occurredAt: "2026-04-01T11:03:00.000Z",
          aggregateKind: "thread",
          aggregateId: ThreadId.make("thread-1"),
          type: "thread.activity-appended",
          payload: {
            threadId: ThreadId.make("thread-1"),
            activity: {
              ...resolvable,
              id: EventId.make("activity-cw-broken"),
              payload: { usedTokens: Number.NaN },
              sequence: 2,
            },
          },
        },
      );

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        // The resolvable row must survive so consumers can still derive a
        // usage value by walking backwards past the malformed row.
        const ids = result.thread.activities.map((activity) => activity.id);
        expect(ids).toEqual(["activity-cw-resolvable", "activity-cw-broken"]);
      }
    });
  });

  describe("thread.turn-diff-completed", () => {
    it("adds a checkpoint and updates latestTurn", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 13,
        occurredAt: "2026-04-01T12:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.turn-diff-completed",
        payload: {
          threadId: ThreadId.make("thread-1"),
          turnId: TurnId.make("turn-1"),
          checkpointTurnCount: 1,
          checkpointRef: CheckpointRef.make("ref-1"),
          status: "ready",
          files: [],
          assistantMessageId: MessageId.make("msg-3"),
          completedAt: "2026-04-01T12:00:00.000Z",
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        expect(result.thread.checkpoints).toHaveLength(1);
        expect(result.thread.latestTurn?.turnId).toBe("turn-1");
        expect(result.thread.latestTurn?.state).toBe("completed");
      }
    });
  });

  describe("thread.reverted", () => {
    it("filters entities to retained turns", () => {
      const threadWithData: OrchestrationThread = {
        ...baseThread,
        messages: [
          {
            id: MessageId.make("msg-1"),
            role: "user",
            text: "First",
            turnId: null,
            streaming: false,
            createdAt: "2026-04-01T01:00:00.000Z",
            updatedAt: "2026-04-01T01:00:00.000Z",
          },
          {
            id: MessageId.make("msg-2"),
            role: "assistant",
            text: "Response 1",
            turnId: TurnId.make("turn-1"),
            streaming: false,
            createdAt: "2026-04-01T02:00:00.000Z",
            updatedAt: "2026-04-01T02:00:00.000Z",
          },
          {
            id: MessageId.make("msg-3"),
            role: "assistant",
            text: "Response 2",
            turnId: TurnId.make("turn-2"),
            streaming: false,
            createdAt: "2026-04-01T03:00:00.000Z",
            updatedAt: "2026-04-01T03:00:00.000Z",
          },
        ],
        checkpoints: [
          {
            turnId: TurnId.make("turn-1"),
            checkpointTurnCount: 1,
            checkpointRef: CheckpointRef.make("ref-1"),
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("msg-2"),
            completedAt: "2026-04-01T02:00:00.000Z",
          },
          {
            turnId: TurnId.make("turn-2"),
            checkpointTurnCount: 2,
            checkpointRef: CheckpointRef.make("ref-2"),
            status: "ready",
            files: [],
            assistantMessageId: MessageId.make("msg-3"),
            completedAt: "2026-04-01T03:00:00.000Z",
          },
        ],
      };

      const result = applyThreadDetailEvent(threadWithData, {
        ...baseEventFields,
        sequence: 14,
        occurredAt: "2026-04-01T04:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.reverted",
        payload: {
          threadId: ThreadId.make("thread-1"),
          turnCount: 1,
        },
      });

      expect(result.kind).toBe("updated");
      if (result.kind === "updated") {
        // turn-2 checkpoint is filtered out (turnCount 2 > revert target 1)
        expect(result.thread.checkpoints).toHaveLength(1);
        expect(result.thread.checkpoints[0]?.turnId).toBe("turn-1");
        // msg-3 (turn-2) is filtered, msg-1 (no turn) and msg-2 (turn-1) remain
        expect(result.thread.messages).toHaveLength(2);
        expect(result.thread.latestTurn?.turnId).toBe("turn-1");
      }
    });
  });

  describe("no-op events", () => {
    it("returns unchanged for approval-response-requested", () => {
      const result = applyThreadDetailEvent(baseThread, {
        ...baseEventFields,
        sequence: 15,
        occurredAt: "2026-04-01T13:00:00.000Z",
        aggregateKind: "thread",
        aggregateId: ThreadId.make("thread-1"),
        type: "thread.approval-response-requested",
        payload: {
          threadId: ThreadId.make("thread-1"),
          requestId: "req-1",
          decision: "approve",
          createdAt: "2026-04-01T13:00:00.000Z",
        },
      } as any);
      expect(result.kind).toBe("unchanged");
    });
  });
});

it.each(["after", ""])("projects queued text %j with the retained image and live turn", (text) => {
  const id = MessageId.make("photo");
  const runId = RunId.make("queued");
  const message = {
    id,
    role: "user",
    createdAt: baseThread.createdAt,
    updatedAt: baseThread.updatedAt,
    text: "before",
    streaming: false,
    turnId: null,
    attachments: [
      {
        type: "image",
        id: "thread-1-screenshot",
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 6,
      },
    ],
  } as const;
  const thread = { ...baseThread, messages: [message], waitingRuns: [{ runId, messageId: id }] };
  const updatedAt = "2026-04-02T00:00:00.000Z";
  const result = applyThreadDetailEvent(thread, {
    ...baseEventFields,
    sequence: 2,
    occurredAt: updatedAt,
    aggregateKind: "thread",
    aggregateId: thread.id,
    type: "thread.message-sent",
    payload: {
      threadId: thread.id,
      messageId: id,
      editedQueuedRunId: runId,
      queueAfterActive: true,
      role: "user",
      text,
      turnId: null,
      streaming: false,
      createdAt: message.createdAt,
      updatedAt,
    },
  });
  expect(result).toMatchObject({
    kind: "updated",
    thread: {
      waitingRuns: thread.waitingRuns,
      messages: [{ ...message, text, updatedAt }],
      latestTurn: thread.latestTurn,
    },
  });
});

it("exposes queue controls only on capable servers and never releases into a running session", () => {
  const runId = RunId.make("next");
  const turnId = TurnId.make("active");
  const waitingRuns = [{ runId, messageId: MessageId.make("message") }];
  const thread = {
    ...baseThread,
    waitingRuns,
    session: {
      threadId: baseThread.id,
      activeTurnId: turnId,
      status: "running",
      providerName: "codex",
      runtimeMode: baseThread.runtimeMode,
      lastError: null,
      updatedAt: baseThread.updatedAt,
    },
  } as const;
  const commands: unknown[] = [];
  const send = (command: unknown) => commands.push(command);
  expect(waitingQueueControls(thread, false, send)).toBeUndefined();
  const live = waitingQueueControls(thread, true, send);
  if (live?.kind !== "hold") throw new Error("Expected hold");
  expect(live.steer).toBeUndefined();
  const eligible = { queueHold: true, promoteQueuedMessage: true };
  const current = threadDeliveryControls(thread, eligible, send).waitingControls;
  if (current?.kind !== "hold" || !current.steer) throw new Error("Expected manual promotion");
  current.steer(runId);
  expect(commands.pop()).toEqual({
    type: "queued-message.promote-to-steer",
    threadId: thread.id,
    queuedRunId: runId,
    targetTurnId: turnId,
  });
  const other = threadDeliveryControls(
    { ...thread, session: { ...thread.session, providerName: "claudeAgent" } },
    eligible,
    send,
  ).waitingControls;
  if (other?.kind !== "hold") throw new Error("Expected hold");
  expect(other.steer).toBeUndefined();
  const claude = threadDeliveryControls(
    { ...thread, session: { ...thread.session, providerName: "claudeAgent" } },
    { ...eligible, claudeActiveSteering: true },
    send,
  ).waitingControls;
  if (claude?.kind !== "hold" || !claude.steer) throw new Error("Expected Claude promotion");
  claude.steer(runId);
  expect(commands.pop()).toMatchObject({
    type: "queued-message.promote-to-steer",
    targetTurnId: turnId,
    queuedRunId: runId,
  });
  live.hold();
  const held = { ...thread, waitingRuns: waitingRuns.map((r) => ({ ...r, queueHeld: true })) };
  expect(waitingQueueControls(held, true, send)).toBeUndefined();
  const idle = { ...held, session: null };
  expect(waitingQueueControls(idle, false, send)).toBeUndefined();
  expect(threadDeliveryControls(idle, eligible, send, true).waitingControls).toBeUndefined();
  const controls = waitingQueueControls(idle, true, send);
  if (controls?.kind !== "resume") throw new Error("Expected resume");
  controls.start(runId);
  controls.resume();
  expect(commands).toEqual([
    { type: "thread.turn.interrupt", threadId: thread.id, turnId, holdQueue: true },
    { type: "queued-run.start", threadId: thread.id, runId },
    { type: "queue.resume", threadId: thread.id },
  ]);
});

describe("workspaceMoveInput", () => {
  const environmentId = EnvironmentId.make("current");
  const thread = { ...baseThread, environmentId };
  const project = { id: thread.projectId, environmentId, workspaceRoot: "/project" };
  it("only offers a new No project destination on supported servers", () => {
    const projects = [{ ...project, title: "Example" }];
    expect(workspaceDestinations(projects, environmentId, false)).toEqual(projects);
    const destination = workspaceDestinations(projects, environmentId, true)[1];
    expect(workspaceMoveInput(thread, destination, "/stale")).toMatchObject({
      projectId: null,
      expectedProjectId: thread.projectId,
      worktreePath: null,
    });
    const scratch = {
      ...projects[0]!,
      id: ProjectId.make("notcodex-scratch-00000000-0000-4000-8000-000000000001"),
    };
    expect(workspaceDestinations([scratch], environmentId, true)).toEqual([scratch]);
    expect(workspaceMoveInput(thread, scratch, "/stale")?.worktreePath).toBeNull();
  });
  it("excludes other environments and unchanged destinations", () => {
    expect(workspaceMoveInput(thread, undefined, "")).toBeNull();
    expect(
      workspaceMoveInput(
        thread,
        { ...project, environmentId: EnvironmentId.make("other") },
        "/new",
      ),
    ).toBeNull();
    expect(workspaceMoveInput(thread, project, "   /project ")).toBeNull();
  });
  it("only repairs the original project root with a different absolute folder", () => {
    const repair = (folder: string) => workspaceRepairInput(thread, project, "/project", folder);
    for (const path of ["", ".", "relative", "/project "]) expect(repair(path)).toBeNull();
    expect(repair(" /new ")).toEqual({
      projectId: thread.projectId,
      expectedMissingWorkspaceRoot: "/project",
      workspaceRoot: "/new",
    });
    expect(repair("C:\\new")?.workspaceRoot).toBe("C:\\new");
    expect(workspaceRepairInput(thread, project, "/stale", "/new")).toBeNull();
    expect(
      workspaceRepairInput({ ...thread, worktreePath: "/checkout" }, project, "/project", "/new"),
    ).toBeNull();
    expect(
      workspaceRepairInput(
        thread,
        { ...project, environmentId: EnvironmentId.make("other") },
        "/project",
        "/new",
      ),
    ).toBeNull();
  });
  it("keeps the expected source folder for a stale move check", () => {
    const source = { ...thread, worktreePath: "/old" };
    expect(workspaceMoveInput(source, project, " ")).toEqual({
      threadId: thread.id,
      projectId: thread.projectId,
      expectedProjectId: thread.projectId,
      expectedWorktreePath: "/old",
      worktreePath: null,
    });
    expect(workspaceMoveInput(source, project, "  /new ")?.worktreePath).toBe("/new");
  });
});

describe("workspace recovery", () => {
  const thread = {
    id: ThreadId.make("thread"),
    worktreePath: null,
    session: { lastError: missingWorkspaceMessage("/original"), updatedAt: "now" },
  };
  it("only checks the current failed folder on a supporting server", () => {
    expect(workspaceRecoveryInput(thread, "/original", false)).toBeNull();
    expect(workspaceRecoveryInput(thread, "/other", true)).toBeNull();
    expect(
      workspaceRecoveryInput(
        { ...thread, session: { ...thread.session, lastError: "permission denied" } },
        "/original",
        true,
      ),
    ).toBeNull();
    expect(
      workspaceRecoveryInput({ ...thread, worktreePath: "/original" }, "/other", true),
    ).toEqual({
      threadId: thread.id,
      path: "/original",
      failedAt: "now",
    });
  });
  it("clears the block after restoration and ignores inconclusive or stale results", () => {
    const input = workspaceRecoveryInput(thread, "/original", true);
    const query = {
      data: { path: "/original", status: "missing" as const },
      error: null,
      isPending: false,
    };
    expect(workspaceRecoveryState(input, { ...query, data: null, isPending: true })).toBe(
      "checking",
    );
    expect(workspaceRecoveryState(input, query)).toBe("missing");
    expect(
      workspaceRecoveryState(input, { ...query, data: { ...query.data, status: "directory" } }),
    ).toBe("directory");
    expect(
      workspaceRecoveryState(input, { ...query, data: { ...query.data, status: "unknown" } }),
    ).toBeNull();
    expect(
      workspaceRecoveryState(input, { ...query, data: { ...query.data, path: "/different" } }),
    ).toBeNull();
    expect(workspaceRecoveryState(input, { ...query, error: "offline" })).toBeNull();
  });
});
