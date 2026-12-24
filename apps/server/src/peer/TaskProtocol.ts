import { PendingRequestInput, QuestionReply } from "../orchestration-v2/DelegatedQuestions.ts";
import {
  LinkedTaskOutputEvent,
  LinkedTaskOutputInput,
  MessageId,
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  RunId,
  OrchestrationV2RunStatus,
  TrimmedNonEmptyString,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import { ProviderTarget } from "../orchestration-v2/DelegationCatalog.ts";

const strict = { parseOptions: { onExcessProperty: "error" as const } };
export const PeerTaskId = LinkedTaskOutputInput.fields.taskId;
export const PeerOutputRequest = Schema.Struct({
  history: LinkedTaskOutputInput.fields.history,
  ifSnapshotMatches: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  ),
  taskId: PeerTaskId,
  childThreadId: ThreadId,
  runId: RunId,
}).annotate(strict);
export type PeerOutputRequest = typeof PeerOutputRequest.Type;
const PeerOutputLine = Schema.fromJsonString(Schema.NullOr(LinkedTaskOutputEvent));
export const encodeOutputLine = Schema.encodeSync(PeerOutputLine);
export const decodeOutputLine = Schema.decodeUnknownEffect(PeerOutputLine);
export const peerOutputRoute = "/api/peer/task-output";
export const PeerTaskRef = Schema.Struct({ taskId: PeerTaskId }).annotate(strict);
export const PeerTaskRequest = Schema.Struct({
  ...PeerTaskRef.fields,
  projectId: ProjectId,
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  isolation: Schema.Literals(["shared", "worktree"]),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  target: ProviderTarget,
}).annotate(strict);
export type PeerTaskRequest = typeof PeerTaskRequest.Type;
export const PeerSend = Schema.Struct({
  ...PeerTaskRef.fields,
  threadId: ThreadId,
  sourceTaskId: PeerTaskId,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  mode: Schema.Literals(["auto", "queue", "steer", "restart"]),
  freshContext: Schema.Boolean,
  senderMode: RuntimeMode,
}).annotate(strict);
export type PeerSend = typeof PeerSend.Type;
export const PeerSubmission = Schema.Union([PeerTaskRequest, PeerSend]);
export type PeerSubmission = typeof PeerSubmission.Type;
export const PeerQuestion = Schema.Struct({
  ...PeerTaskRef.fields,
  threadId: ThreadId,
  action: Schema.Literals(["read", "respond"]),
  requestId: EventId,
  answers: PendingRequestInput.fields.answers,
}).annotate(strict);
export type PeerQuestion = typeof PeerQuestion.Type;
export const PeerQuestionOperation = Schema.Struct({
  name: Schema.Literal("notcodex_pending_request"),
  arguments: PeerQuestion,
});
export const PeerQuestionResult = QuestionReply;
export const PeerTaskOperation = Schema.Union([
  Schema.Struct({ name: Schema.Literal("notcodex_thread_send"), arguments: PeerSend }),
  Schema.Struct({ name: Schema.Literal("delegate_task"), arguments: PeerTaskRequest }),
  Schema.Struct({ name: Schema.Literal("task_status"), arguments: PeerTaskRef }),
  Schema.Struct({ name: Schema.Literal("task_cancel"), arguments: PeerTaskRef }),
]);
export type PeerTaskOperation = typeof PeerTaskOperation.Type;
export const TaskResult = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  childThreadId: ThreadId,
  messageId: Schema.optionalKey(MessageId),
  delivery: Schema.optionalKey(Schema.Literals(["started", "queued", "steered", "restarted"])),
  read: Schema.optionalKey(Schema.Boolean),
  liveOwnerTaskId: Schema.optionalKey(PeerTaskId),
  model: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  runId: RunId,
  status: OrchestrationV2RunStatus,
  workState: Schema.Literals(["working", "needs_input", "result_available"]),
  waitTimedOut: Schema.optionalKey(Schema.Boolean),
  pendingQuestionRequestIds: Schema.optionalKey(Schema.Array(EventId)),
  summary: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(EnvironmentId),
});
export type TaskResult = typeof TaskResult.Type;
// Older linked clients reject the whole task when they see question IDs.
// Keep reporting needs_input until the caller advertises support.
export const peerQuestionsHeader = "x-notcodex-task-questions";
export function peerTaskReply(result: TaskResult, supportsQuestions: boolean): TaskResult {
  if (supportsQuestions || !result.pendingQuestionRequestIds) return result;
  const { pendingQuestionRequestIds: _, ...legacy } = result;
  return legacy;
}

export const RemoteReceipt = Schema.Struct({
  taskId: PeerTaskId,
  environmentId: EnvironmentId,
  status: Schema.Literals(["submitting", "failed", "cancelled"]),
  workState: Schema.Literals(["working", "result_available"]),
  summary: Schema.optionalKey(Schema.String),
  waitTimedOut: Schema.optionalKey(Schema.Boolean),
});
export const RemoteResult = Schema.Union([TaskResult, RemoteReceipt]);
export type RemoteResult = typeof RemoteResult.Type;

export const taskFinished = (status: OrchestrationV2RunStatus) =>
  ["completed", "cancelled", "interrupted", "failed", "rolled_back"].includes(status);
