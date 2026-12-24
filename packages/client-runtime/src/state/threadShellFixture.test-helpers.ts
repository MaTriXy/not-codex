import { ProjectId, ProviderInstanceId, ThreadId, TurnId } from "@notcodex/contracts";
export const stubThread = {
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Test Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  session: null,
} as const;

export const finished = {
  ...stubThread,
  latestTurn: {
    turnId: TurnId.make("turn-1"),
    state: "completed",
    requestedAt: stubThread.createdAt,
    startedAt: stubThread.createdAt,
    completedAt: stubThread.updatedAt,
    assistantMessageId: null,
  },
} as const;
export const running = {
  ...finished,
  latestTurn: { ...finished.latestTurn, state: "running", completedAt: null },
} as const;
export const page = {
  snapshotSequence: 60,
  eventLogId: "saved",
  thread: {
    ...finished,
    deletedAt: null,
    messages: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
  },
  page: { snapshotSequence: 60, beforeCursor: "older", hasMore: true },
} as const;
