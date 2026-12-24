import {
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
export const PeerTaskId = Schema.String.check(Schema.isPattern(/^remote-[0-9a-f]{64}$/));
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
export const PeerTaskOperation = Schema.Union([
  Schema.Struct({ name: Schema.Literal("delegate_task"), arguments: PeerTaskRequest }),
  Schema.Struct({ name: Schema.Literal("task_status"), arguments: PeerTaskRef }),
  Schema.Struct({ name: Schema.Literal("task_cancel"), arguments: PeerTaskRef }),
]);
export type PeerTaskOperation = typeof PeerTaskOperation.Type;
export const TaskResult = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  childThreadId: ThreadId,
  runId: RunId,
  status: OrchestrationV2RunStatus,
  workState: Schema.Literals(["working", "needs_input", "result_available"]),
  waitTimedOut: Schema.optionalKey(Schema.Boolean),
  pendingQuestionRequestIds: Schema.optionalKey(Schema.Array(EventId)),
  summary: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(EnvironmentId),
});
export type TaskResult = typeof TaskResult.Type;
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
