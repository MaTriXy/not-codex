import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  EventId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  ContextHandoffId,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RuntimeTaskId,
  RunId,
  ThreadId,
  TurnId,
} from "./baseSchemas.ts";
import {
  ModelSelection,
  OrchestrationCheckpointFile,
  OrchestrationCheckpointFileTotals,
  OrchestrationProposedPlanId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadLaunchWorkspaceStrategy,
} from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const ThreadWorkspaceStatus = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["directory", "missing", "not-directory", "unknown"]),
});
export type ThreadWorkspaceStatus = typeof ThreadWorkspaceStatus.Type;

// V2 run history at the existing Not Codex wire boundary.
export const OrchestrationV2RunStatus = Schema.Literals([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);
export type OrchestrationV2RunStatus = typeof OrchestrationV2RunStatus.Type;

export const OrchestrationV2Run = Schema.Struct({
  /** The provider already received this notification. Its input ID is internal. */
  backgroundWake: Schema.optionalKey(
    Schema.Struct({
      eventSequence: PositiveInt,
      taskIds: Schema.Array(RuntimeTaskId),
      /** Local launch resolved by the server when all jobs share a parent. */
      delegatedFromRunId: Schema.optionalKey(RunId),
    }),
  ),
  manualContinuationOfRunId: Schema.optionalKey(RunId),
  freshContext: Schema.optionalKey(Schema.Boolean),
  id: RunId,
  threadId: ThreadId,
  ordinal: PositiveInt,
  providerInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  userMessageId: MessageId,
  rootNodeId: Schema.NullOr(NodeId),
  activeAttemptId: Schema.NullOr(RunAttemptId),
  status: OrchestrationV2RunStatus,
  queuePosition: Schema.optional(Schema.NullOr(PositiveInt)),
  queueHeld: Schema.optional(Schema.Boolean),
  steerWhenReadyRunId: Schema.optionalKey(RunId),
  workspacePreparation: Schema.optionalKey(ThreadLaunchWorkspaceStrategy),
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  checkpointId: Schema.NullOr(CheckpointId),
  contextHandoffId: Schema.NullOr(ContextHandoffId),
  sourcePlanRef: Schema.optional(
    Schema.Struct({ threadId: ThreadId, planId: OrchestrationProposedPlanId }),
  ),
});
export type OrchestrationV2Run = typeof OrchestrationV2Run.Type;

const HandoffModel = Schema.Struct({ instanceId: ProviderInstanceId, model: Schema.String });
export const OrchestrationV2Handoff = Schema.Struct({
  from: Schema.Array(HandoffModel),
  to: HandoffModel,
  exchangeCount: PositiveInt,
});
export type OrchestrationV2Handoff = typeof OrchestrationV2Handoff.Type;

export const OrchestrationV2RunAttempt = Schema.Struct({
  // A restart may replace the model on the run. Retain the actual attempt.
  model: Schema.optionalKey(Schema.String),
  handoff: Schema.optionalKey(OrchestrationV2Handoff),
  id: RunAttemptId,
  // Provider-thread rows can be reused after recovery; retain the native input destination.
  nativeThreadId: Schema.optional(Schema.String),
  runId: RunId,
  attemptOrdinal: PositiveInt,
  userMessageId: Schema.optionalKey(MessageId),
  rootNodeId: NodeId,
  providerInstanceId: ProviderInstanceId,
  providerThreadId: ProviderThreadId,
  providerTurnId: Schema.NullOr(ProviderTurnId),
  reason: Schema.Literals(["initial", "steering_restart", "retry", "provider_recovery"]),
  status: Schema.Literals([
    "pending",
    "running",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "superseded",
  ]),
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  /** The thread's modes when this attempt's turn started. A later change reaches only the next turn. */
  startedModes: Schema.optional(
    Schema.Struct({ runtimeMode: RuntimeMode, interactionMode: ProviderInteractionMode }),
  ),
});
export type OrchestrationV2RunAttempt = typeof OrchestrationV2RunAttempt.Type;

export const OrchestrationV2CheckpointFileSummary = OrchestrationCheckpointFile;
export type OrchestrationV2CheckpointFileSummary = typeof OrchestrationV2CheckpointFileSummary.Type;

export const OrchestrationV2CheckpointFileTotals = OrchestrationCheckpointFileTotals;

export const OrchestrationV2CheckpointScope = Schema.Struct({
  id: CheckpointScopeId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: NodeId,
  parentScopeId: Schema.NullOr(CheckpointScopeId),
  providerThreadId: Schema.NullOr(ProviderThreadId),
  kind: Schema.Literals(["root_run", "subagent", "tool", "provider_thread", "manual"]),
  ordinalWithinParent: NonNegativeInt,
  advancesAppRunCount: Schema.Boolean,
  cwd: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.NonEmptyString),
  repositoryPath: Schema.optionalKey(Schema.NonEmptyString),
  createdAt: IsoDateTime,
});
export type OrchestrationV2CheckpointScope = typeof OrchestrationV2CheckpointScope.Type;
export type OrchestrationV2CheckpointFileTotals = typeof OrchestrationV2CheckpointFileTotals.Type;

export const OrchestrationV2Checkpoint = Schema.Struct({
  id: CheckpointId,
  threadId: ThreadId,
  scopeId: CheckpointScopeId,
  runId: Schema.NullOr(RunId),
  nodeId: NodeId,
  parentCheckpointId: Schema.NullOr(CheckpointId),
  ordinalWithinScope: NonNegativeInt,
  appRunOrdinal: Schema.NullOr(PositiveInt),
  ref: CheckpointRef,
  conversationOnly: Schema.optional(Schema.Literal(true)),
  status: Schema.Literals(["ready", "missing", "error", "stale"]),
  files: Schema.Array(OrchestrationV2CheckpointFileSummary),
  filesTotal: Schema.optionalKey(OrchestrationV2CheckpointFileTotals),
  capturedAt: IsoDateTime,
});
export type OrchestrationV2Checkpoint = typeof OrchestrationV2Checkpoint.Type;

export const DelegatedTaskSummary = Schema.Struct({
  taskId: Schema.String,
  launchId: EventId,
  childThreadId: ThreadId,
  parentRunId: RunId,
  title: Schema.String,
  role: Schema.String,
  model: Schema.String,
  status: OrchestrationV2RunStatus,
  needsInput: Schema.Boolean,
  background: Schema.Boolean,
  archived: Schema.Boolean,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  summary: Schema.NullOr(Schema.String),
});
export type DelegatedTaskSummary = typeof DelegatedTaskSummary.Type;
export const LinkedTaskSummary = Schema.Struct({
  ...DelegatedTaskSummary.fields,
  environmentId: EnvironmentId,
  environmentLabel: Schema.String,
  childThreadId: Schema.NullOr(ThreadId),
  offline: Schema.Boolean,
  stopping: Schema.Boolean,
});
export type LinkedTaskSummary = typeof LinkedTaskSummary.Type;

// A relationship grants no access. Only the parent server reports it.
// A null environment means the child runs on the same server.
export const TaskRelationship = Schema.Struct({
  parentThreadId: ThreadId,
  childEnvironmentId: Schema.NullOr(EnvironmentId),
  childThreadId: Schema.NullOr(ThreadId),
  status: Schema.Literals(["working", "input", "idle"]),
});
export type TaskRelationship = typeof TaskRelationship.Type;

// A linked task grants access to its own result only. The caller cannot
// supply a remote address, credential or provider turn.
const LinkedHistoryId = Schema.String.check(Schema.isMaxLength(1024));
export const LinkedHistoryCursor = Schema.Struct({
  beforeCursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  beforeItem: Schema.optionalKey(Schema.Struct({ id: LinkedHistoryId, offset: NonNegativeInt })),
});
export type LinkedHistoryCursor = typeof LinkedHistoryCursor.Type;
const LinkedHistoryHash = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const LINKED_HISTORY_TEXT_LIMIT = 65536;
export const LINKED_HISTORY_ITEM_LIMIT = 128;
const LinkedHistoryText = Schema.String.check(Schema.isMaxLength(LINKED_HISTORY_TEXT_LIMIT));
export const LinkedHistoryItem = Schema.Struct({
  id: LinkedHistoryId,
  role: Schema.Literals(["user", "assistant", "plan", "activity"]),
  text: LinkedHistoryText,
  streaming: Schema.Boolean,
  continued: Schema.Boolean,
});
export type LinkedHistoryItem = typeof LinkedHistoryItem.Type;
export const LinkedHistoryPage = Schema.Struct({
  kind: Schema.Literal("history"),
  hash: LinkedHistoryHash,
  older: Schema.NullOr(LinkedHistoryCursor),
  items: Schema.Array(LinkedHistoryItem).check(Schema.isMaxLength(LINKED_HISTORY_ITEM_LIMIT)),
});
export type LinkedHistoryPage = typeof LinkedHistoryPage.Type;
export const LinkedTaskOutputInput = Schema.Struct({
  history: Schema.optionalKey(LinkedHistoryCursor),
  threadId: ThreadId,
  environmentId: EnvironmentId,
  childThreadId: ThreadId,
  taskId: Schema.String.check(Schema.isPattern(/^remote-[0-9a-f]{64}$/)),
});
export type LinkedTaskOutputInput = typeof LinkedTaskOutputInput.Type;
const LinkedTaskText = Schema.String.check(Schema.isMaxLength(32000));
export const LinkedTaskOutput = Schema.Struct({
  kind: Schema.Literal("snapshot"),
  status: OrchestrationV2RunStatus,
  historyEnabled: Schema.optionalKey(Schema.Boolean),
  text: LinkedTaskText,
  truncated: Schema.Boolean,
});
export type LinkedTaskOutput = typeof LinkedTaskOutput.Type;
export const LinkedTaskOutputEvent = Schema.Union([
  LinkedHistoryPage,
  Schema.Struct({ kind: Schema.Literal("history-current"), hash: LinkedHistoryHash }),
  Schema.Struct({
    kind: Schema.Literal("history-append"),
    previous: LinkedHistoryHash,
    hash: LinkedHistoryHash,
    id: LinkedHistoryId,
    text: LinkedHistoryText,
    streaming: Schema.Boolean,
  }),
  LinkedTaskOutput,
  Schema.Struct({
    ...LinkedTaskOutput.fields,
    kind: Schema.Literal("append"),
    offset: NonNegativeInt,
  }),
  Schema.Struct({ kind: Schema.Literal("reconnecting") }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
]);
export type LinkedTaskOutputEvent = typeof LinkedTaskOutputEvent.Type;

export const DelegatedTaskSnapshot = Schema.Struct({
  threadId: ThreadId,
  /** Only the current provider attempt may associate a live task with the visible turn. */
  activeParent: Schema.optionalKey(Schema.Struct({ runId: RunId, turnId: TurnId })),
  tasks: Schema.Array(DelegatedTaskSummary),
  linkedTasks: Schema.optionalKey(Schema.Array(LinkedTaskSummary)),
});
export type DelegatedTaskSnapshot = typeof DelegatedTaskSnapshot.Type;

export const OrchestrationV2RunHistoryInput = Schema.Struct({
  threadId: ThreadId,
  afterOrdinal: Schema.optionalKey(NonNegativeInt),
});
export type OrchestrationV2RunHistoryInput = typeof OrchestrationV2RunHistoryInput.Type;

export const OrchestrationV2RunHistory = Schema.Struct({
  runs: Schema.Array(OrchestrationV2Run),
  attempts: Schema.Array(OrchestrationV2RunAttempt),
  checkpointScopes: Schema.optionalKey(Schema.Array(OrchestrationV2CheckpointScope)),
  checkpoints: Schema.optionalKey(Schema.Array(OrchestrationV2Checkpoint)),
  nextAfterOrdinal: Schema.NullOr(PositiveInt),
});
export type OrchestrationV2RunHistory = typeof OrchestrationV2RunHistory.Type;

export class OrchestrationGetRunHistoryError extends Schema.TaggedErrorClass<OrchestrationGetRunHistoryError>()(
  "OrchestrationGetRunHistoryError",
  { message: Schema.String },
) {}
