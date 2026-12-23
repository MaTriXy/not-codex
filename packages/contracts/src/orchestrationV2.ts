import * as Schema from "effect/Schema";
import {
  CheckpointId,
  ContextHandoffId,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "./baseSchemas.ts";
import {
  ModelSelection,
  OrchestrationProposedPlanId,
  ProviderInteractionMode,
  RuntimeMode,
} from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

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

export const OrchestrationV2RunAttempt = Schema.Struct({
  id: RunAttemptId,
  // Provider-thread rows can be reused after recovery; retain the native input destination.
  nativeThreadId: Schema.optional(Schema.String),
  runId: RunId,
  attemptOrdinal: PositiveInt,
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

export const OrchestrationV2RunHistoryInput = Schema.Struct({
  threadId: ThreadId,
  afterOrdinal: Schema.optionalKey(NonNegativeInt),
});
export type OrchestrationV2RunHistoryInput = typeof OrchestrationV2RunHistoryInput.Type;

export const OrchestrationV2RunHistory = Schema.Struct({
  runs: Schema.Array(OrchestrationV2Run),
  attempts: Schema.Array(OrchestrationV2RunAttempt),
  nextAfterOrdinal: Schema.NullOr(PositiveInt),
});
export type OrchestrationV2RunHistory = typeof OrchestrationV2RunHistory.Type;

export class OrchestrationGetRunHistoryError extends Schema.TaggedErrorClass<OrchestrationGetRunHistoryError>()(
  "OrchestrationGetRunHistoryError",
  { message: Schema.String },
) {}
