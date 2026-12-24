import { McpServerName, SkillSwitch, ThreadToolOverrides } from "./agentTools.ts";
import { VcsStatusChangeRequest } from "./git.ts";
import { PullRequestDetail } from "./pullRequest.ts";
import { BackgroundTaskWait, NativeForkPoint, ProviderBackgroundWake } from "./providerRuntime.ts";
import { withThreadWire } from "./orchestrationThreadWire.ts";
import { withShellWire } from "./orchestrationShellWire.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Struct from "effect/Struct";
import { ProviderOptionSelections } from "./model.ts";
import { RepositoryIdentity, ThreadEnvMode } from "./environment.ts";
import {
  ApprovalRequestId,
  CheckpointRef,
  ClientSurface,
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderItemId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const ORCHESTRATION_WS_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getWorkspaceStatus: "orchestration.getWorkspaceStatus",
  searchThreads: "orchestration.searchThreads",
  getRunHistory: "orchestration.getRunHistory",
  subscribeTaskRelationships: "orchestration.subscribeTaskRelationships",
  subscribeLinkedTaskOutput: "orchestration.subscribeLinkedTaskOutput",
  subscribeDelegatedTasks: "orchestration.subscribeDelegatedTasks",
  stopSubagent: "orchestration.stopSubagent",
  getWorkflowScript: "orchestration.getWorkflowScript",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  getArchivedShellSnapshot: "orchestration.getArchivedShellSnapshot",
  subscribeShell: "orchestration.subscribeShell",
  subscribeThread: "orchestration.subscribeThread",
} as const;

export const ProviderApprovalPolicy = Schema.Literals([
  "untrusted",
  "on-failure",
  "on-request",
  "never",
]);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;
export const ProviderSandboxMode = Schema.Literals([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;

/**
 * `ModelSelection` — selection of a model on a configured provider instance.
 *
 * The routing key is `instanceId` (a user-defined slug identifying one
 * configured provider instance). Drivers, credentials, working-directory
 * bindings, and any other per-instance state are recovered from the
 * runtime registry via the instance id.
 *
 * Wire legacy: persisted selections produced before the driver/instance
 * split carried a `provider: <driver-id>` field instead. The schema absorbs
 * that shape via a pre-decoding transform — `{provider, model}` is promoted
 * to `{instanceId: defaultInstanceIdForDriver(provider), model}`. No
 * post-decode compatibility code lives in the runtime; the transform is the
 * only compat surface.
 */
const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});

// Source shape for persisted legacy payloads. Fields are typed as
// `Schema.Unknown` so malformed drafts still make it into the transform and
// fail validation through the target schema (with proper error messages)
// rather than at the source-struct layer where the error is less actionable.
const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.Unknown),
  instanceId: Schema.optional(Schema.Unknown),
  model: Schema.Unknown,
  options: Schema.optional(Schema.Unknown),
});

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(
    ModelSelectionWire,
    SchemaTransformation.transformOrFail({
      decode: (raw) => {
        // Resolve the routing key: prefer an explicit `instanceId`; fall
        // back to promoting the legacy `provider` slug (the canonical
        // `defaultInstanceIdForDriver` mapping) so persisted rollout-era
        // payloads decode without data loss. The target schema brands the
        // string as `ProviderInstanceId`.
        const instanceIdSource =
          raw.instanceId !== undefined
            ? raw.instanceId
            : typeof raw.provider === "string"
              ? raw.provider
              : undefined;
        const base: Record<string, unknown> = {
          instanceId: instanceIdSource,
          model: raw.model,
        };
        if (raw.options !== undefined) base.options = raw.options;
        return Effect.succeed(base as typeof ModelSelectionWire.Encoded);
      },
      encode: (value) => {
        const base: Record<string, unknown> = {
          model: value.model,
          instanceId: value.instanceId,
        };
        if (value.options !== undefined) base.options = value.options;
        return Effect.succeed(base as typeof ModelSelectionSource.Encoded);
      },
    }),
  ),
);
export type ModelSelection = typeof ModelSelection.Type;

export const RuntimeMode = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "full-access",
]);
export type RuntimeMode = typeof RuntimeMode.Type;
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
export const ProviderInteractionMode = Schema.Literals(["default", "plan"]);
export type ProviderInteractionMode = typeof ProviderInteractionMode.Type;
export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = "default";
export const ProviderRequestKind = Schema.Literals(["command", "file-read", "file-change"]);
export type ProviderRequestKind = typeof ProviderRequestKind.Type;
export const AssistantDeliveryMode = Schema.Literals(["buffered", "streaming"]);
export type AssistantDeliveryMode = typeof AssistantDeliveryMode.Type;
export const ProviderApprovalDecision = Schema.Literals([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);
export type ProviderApprovalDecision = typeof ProviderApprovalDecision.Type;
export const ProviderUserInputAnswers = Schema.Record(Schema.String, Schema.Unknown);
export type ProviderUserInputAnswers = typeof ProviderUserInputAnswers.Type;

export const PROVIDER_SEND_TURN_MAX_INPUT_CHARS = 120_000;
export const PROVIDER_SEND_TURN_MAX_ATTACHMENTS = 8;
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES = [
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
const PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS = 14_000_000;
const CHAT_ATTACHMENT_ID_MAX_CHARS = 128;
// Correlation id is command id by design in this model.
export const CorrelationId = CommandId;
export type CorrelationId = typeof CorrelationId.Type;

const ChatAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CHAT_ATTACHMENT_ID_MAX_CHARS),
  Schema.isPattern(/^[a-z0-9_-]+$/i),
);
export type ChatAttachmentId = typeof ChatAttachmentId.Type;

export const ChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100), Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
});
export type ChatImageAttachment = typeof ChatImageAttachment.Type;

export const ChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES),
  ),
});
export type ChatFileAttachment = typeof ChatFileAttachment.Type;

/**
 * Catch-all for attachment types this build does not know. Attachments ride on
 * persisted events and thread streams, so a newer server or client must be able
 * to introduce a type without making older readers fail to decode the whole
 * message. Decoders keep the shared base fields; consumers skip these or render
 * them as unsupported. Mirrors how `OrchestrationThreadActivity` keeps `kind`
 * open. The known discriminators are excluded so a malformed image or file
 * attachment fails its own schema instead of sliding through here with its
 * size and mime constraints unchecked.
 */
export const ChatUnknownAttachment = Schema.Struct({
  type: TrimmedNonEmptyString.check(
    Schema.isMaxLength(50),
    Schema.isPattern(/^(?!(?:image|file)$)/),
  ),
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt,
});
export type ChatUnknownAttachment = typeof ChatUnknownAttachment.Type;

const UploadChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100), Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
  dataUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS),
  ),
});
export type UploadChatImageAttachment = typeof UploadChatImageAttachment.Type;

export const ChatAttachment = Schema.Union([
  ChatImageAttachment,
  ChatFileAttachment,
  ChatUnknownAttachment,
]);
export type ChatAttachment = typeof ChatAttachment.Type;
const UploadChatAttachment = Schema.Union([UploadChatImageAttachment]);
export type UploadChatAttachment = typeof UploadChatAttachment.Type;

export const ProjectScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);
export type ProjectScriptIcon = typeof ProjectScriptIcon.Type;

export const ProjectScript = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  icon: ProjectScriptIcon,
  runOnWorktreeCreate: Schema.Boolean,
  /**
   * URL to open in the in-app browser preview when this script runs (or
   * when the user explicitly requests a preview). Optional; only honored on
   * the desktop build.
   */
  previewUrl: Schema.optional(TrimmedNonEmptyString),
  /**
   * When true, automatically open the preview panel pointed at `previewUrl`
   * the moment this script starts. Ignored without `previewUrl` or on web.
   */
  autoOpenPreview: Schema.optional(Schema.Boolean),
});
export type ProjectScript = typeof ProjectScript.Type;

export const ProjectFaviconPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i),
);
export type ProjectFaviconPath = typeof ProjectFaviconPath.Type;

export const OrchestrationProject = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  // Null or absent means the environment-wide setting applies.
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  faviconPath: Schema.optional(Schema.NullOr(ProjectFaviconPath)),
  scripts: Schema.Array(ProjectScript),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationProject = typeof OrchestrationProject.Type;

export const OrchestrationMessageRole = Schema.Literals(["user", "assistant", "system"]);
export type OrchestrationMessageRole = typeof OrchestrationMessageRole.Type;

export const OrchestrationMessage = Schema.Struct({
  id: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationMessage = typeof OrchestrationMessage.Type;

export const OrchestrationProposedPlanId = TrimmedNonEmptyString;
export type OrchestrationProposedPlanId = typeof OrchestrationProposedPlanId.Type;

export const OrchestrationProposedPlan = Schema.Struct({
  id: OrchestrationProposedPlanId,
  turnId: Schema.NullOr(TurnId),
  planMarkdown: TrimmedNonEmptyString,
  implementedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  implementationThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProposedPlan = typeof OrchestrationProposedPlan.Type;

const SourceProposedPlanReference = Schema.Struct({
  threadId: ThreadId,
  planId: OrchestrationProposedPlanId,
});

export const OrchestrationSessionStatus = Schema.Literals([
  "idle",
  "starting",
  "running",
  "ready",
  "interrupted",
  "stopped",
  "error",
]);
export type OrchestrationSessionStatus = typeof OrchestrationSessionStatus.Type;

export const OrchestrationSession = Schema.Struct({
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(TrimmedNonEmptyString),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  activeTurnId: Schema.NullOr(TurnId),
  lastError: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});
export type OrchestrationSession = typeof OrchestrationSession.Type;

export const OrchestrationCheckpointFile = Schema.Struct({
  // Git paths may include leading and trailing spaces.
  path: Schema.NonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationCheckpointFile = typeof OrchestrationCheckpointFile.Type;

export const OrchestrationCheckpointFileTotals = Schema.Struct({
  count: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});

export const OrchestrationCheckpointWorkspace = Schema.Struct({
  cwd: Schema.NonEmptyString,
  repositories: Schema.Array(
    Schema.Struct({
      path: Schema.NonEmptyString,
      cwd: Schema.NonEmptyString,
      filesTotal: OrchestrationCheckpointFileTotals,
    }),
  ),
});
export type OrchestrationCheckpointWorkspace = typeof OrchestrationCheckpointWorkspace.Type;

export const OrchestrationCheckpointStatus = Schema.Literals(["ready", "missing", "error"]);
export type OrchestrationCheckpointStatus = typeof OrchestrationCheckpointStatus.Type;

export const OrchestrationCheckpointSummary = Schema.Struct({
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type OrchestrationCheckpointSummary = typeof OrchestrationCheckpointSummary.Type;

export const OrchestrationThreadActivityTone = Schema.Literals([
  "info",
  "tool",
  "approval",
  "error",
]);
export type OrchestrationThreadActivityTone = typeof OrchestrationThreadActivityTone.Type;

export const OrchestrationThreadActivity = Schema.Struct({
  id: EventId,
  tone: OrchestrationThreadActivityTone,
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  payload: Schema.Unknown,
  turnId: Schema.NullOr(TurnId),
  sequence: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
});
export type OrchestrationThreadActivity = typeof OrchestrationThreadActivity.Type;

const OrchestrationLatestTurnState = Schema.Literals([
  "running",
  "interrupted",
  "completed",
  "error",
]);
export type OrchestrationLatestTurnState = typeof OrchestrationLatestTurnState.Type;

export const OrchestrationLatestTurn = Schema.Struct({
  turnId: TurnId,
  state: OrchestrationLatestTurnState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
});
export type OrchestrationLatestTurn = typeof OrchestrationLatestTurn.Type;

export const ThreadTitleRegeneration = Schema.Struct({
  requestId: CommandId,
  startedAt: IsoDateTime,
});
export type ThreadTitleRegeneration = typeof ThreadTitleRegeneration.Type;

const ThreadPullRequestTarget = Schema.Struct({
  projectId: ProjectId,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
});
// Persist only sidebar and settlement data. Bodies, viewer rights and comments
// belong to the authenticated detail query.
export const ThreadPullRequestSnapshot = Schema.Struct({
  ...VcsStatusChangeRequest.fields,
  provider: PullRequestDetail.fields.provider,
  updatedAt: IsoDateTime,
  syncedAt: IsoDateTime,
  isDraft: Schema.Boolean,
  mergeability: PullRequestDetail.fields.mergeability,
  additions: PullRequestDetail.fields.additions,
  deletions: PullRequestDetail.fields.deletions,
  changedFiles: PullRequestDetail.fields.changedFiles,
});
export type ThreadPullRequestSnapshot = typeof ThreadPullRequestSnapshot.Type;

export const ThreadLinkedPullRequest = Schema.Struct({
  ...ThreadPullRequestTarget.fields,
  snapshot: Schema.optionalKey(ThreadPullRequestSnapshot),
  linkedAt: Schema.optionalKey(IsoDateTime),
  source: Schema.optionalKey(Schema.Literal("agent")),
});
export type ThreadLinkedPullRequest = typeof ThreadLinkedPullRequest.Type;

export const ThreadPullRequestDiscovery = Schema.Struct({
  branchPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  dismissed: Schema.Array(TrimmedNonEmptyString),
});
export type ThreadPullRequestDiscovery = typeof ThreadPullRequestDiscovery.Type;

export const ThreadForkSource = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  title: TrimmedNonEmptyString,
});
export type ThreadForkSource = typeof ThreadForkSource.Type;

export const ThreadSideChatSource = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.NullOr(TurnId),
  title: TrimmedNonEmptyString,
});
export type ThreadSideChatSource = typeof ThreadSideChatSource.Type;

export const OrchestrationThread = Schema.Struct({
  pendingMergeBackFrom: Schema.optional(ThreadId),
  sideChatOf: Schema.optional(ThreadSideChatSource),
  forkedFrom: Schema.optional(ThreadForkSource),
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  linkedPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  additionalPullRequests: Schema.optional(Schema.NullOr(Schema.Array(ThreadLinkedPullRequest))),
  pullRequestDiscovery: Schema.optional(Schema.NullOr(ThreadPullRequestDiscovery)),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  settledAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // When the thread last re-entered the active list (any thread.unsettled).
  // Anchors the active-list sort so an unsettled thread surfaces at the top
  // instead of sinking back to its creation-order slot. Cleared on settle.
  // Optional so payloads from pre-stamp servers still decode.
  unsettledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Snooze is an overlay on the active lifecycle, not a fourth destination:
  // a snoozed thread stays "active" in the model and is only suppressed from
  // the inbox until snoozedUntil passes (or the thread raises its hand).
  // Optional so payloads from pre-snooze servers still decode.
  toolOverrides: Schema.optional(ThreadToolOverrides),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  // Optional so payloads from pre-pinning servers remain compatible.
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  pinOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  // Pending-only state. Optional so older servers remain compatible.
  titleRegeneration: Schema.optional(Schema.NullOr(ThreadTitleRegeneration)),
  deletedAt: Schema.NullOr(IsoDateTime),
  /** Explicit destination while an older native session still owns the thread. */
  providerSwitchTarget: Schema.optional(Schema.NullOr(ProviderInstanceId)),
  /** Only sends still waiting for release. Absent on older servers. */
  nativeResumeRunId: Schema.optional(RunId),
  resumableRunId: Schema.optional(RunId),
  failedPreparationRunId: Schema.optional(RunId),
  waitingRuns: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        runId: RunId,
        messageId: MessageId,
        queueHeld: Schema.optionalKey(Schema.Boolean),
        freshContext: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  messages: Schema.Array(OrchestrationMessage),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  activities: Schema.Array(OrchestrationThreadActivity),
  checkpoints: Schema.Array(OrchestrationCheckpointSummary),
  session: Schema.NullOr(OrchestrationSession),
});
export type OrchestrationThread = typeof OrchestrationThread.Type;

export const OrchestrationReadModel = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProject),
  threads: Schema.Array(OrchestrationThread),
  updatedAt: IsoDateTime,
});
export type OrchestrationReadModel = typeof OrchestrationReadModel.Type;

export const OrchestrationProjectShell = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  faviconPath: Schema.optional(Schema.NullOr(ProjectFaviconPath)),
  scripts: Schema.Array(ProjectScript),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProjectShell = typeof OrchestrationProjectShell.Type;

// The shell contains references only. Commands stay in thread detail.
export const BackgroundTaskRef = Schema.Struct({
  wait: Schema.optional(BackgroundTaskWait),
  taskId: TrimmedNonEmptyString,
  taskType: Schema.Literals(["local_bash", "mcp_task"]),
  activityId: EventId,
  startedAt: IsoDateTime,
});
export type BackgroundTaskRef = typeof BackgroundTaskRef.Type;

export const OrchestrationThreadShell = Schema.Struct({
  sideChatOf: Schema.optional(ThreadSideChatSource),
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  linkedPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  additionalPullRequests: Schema.optional(Schema.NullOr(Schema.Array(ThreadLinkedPullRequest))),
  pullRequestDiscovery: Schema.optional(Schema.NullOr(ThreadPullRequestDiscovery)),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  settledAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // See OrchestrationThread.unsettledAt: last re-entry into the active list.
  unsettledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  toolOverrides: Schema.optional(ThreadToolOverrides),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  pinOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  titleRegeneration: Schema.optional(Schema.NullOr(ThreadTitleRegeneration)),
  session: Schema.NullOr(OrchestrationSession),
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  hasPendingApprovals: Schema.Boolean,
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
  /** Active command references for the details view. */
  backgroundTasks: Schema.optional(Schema.NullOr(Schema.Array(BackgroundTaskRef))),
  /**
   * Native background work alive after the turn settles: "working" while
   * subagents/workflows run, "monitoring" when watch loops are the only
   * live work. Optional so old servers/clients interop; absent = none.
   */
  backgroundLiveness: Schema.optional(Schema.NullOr(Schema.Literals(["working", "monitoring"]))),
  planProgress: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        step: TrimmedNonEmptyString,
        completedSteps: NonNegativeInt,
        totalSteps: NonNegativeInt,
      }),
    ),
  ),
});
export type OrchestrationThreadShell = typeof OrchestrationThreadShell.Type;

const EventLogId = Schema.optionalKey(TrimmedNonEmptyString);
const EventLogResume = {
  eventLogId: EventLogId,
  requestCompletionMarker: Schema.optionalKey(Schema.Boolean),
};
const OrchestrationSynchronized = Schema.Struct({
  kind: Schema.Literal("synchronized"),
  sequence: NonNegativeInt,
  eventLogId: TrimmedNonEmptyString,
});

export const OrchestrationShellSnapshot = Schema.Struct({
  /** Identities of the repositories resolved when the server loaded this snapshot. */
  projectIdentities: Schema.optionalKey(Schema.String),
  eventLogId: EventLogId,
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProjectShell),
  threads: Schema.Array(OrchestrationThreadShell),
  updatedAt: IsoDateTime,
});
export type OrchestrationShellSnapshot = typeof OrchestrationShellSnapshot.Type;

// Sparse updates replace whole fields. Omitted fields, including those with
// decoding defaults on a full row, must leave the current value untouched.
export const OrchestrationThreadShellPatch = Schema.Struct({
  sideChatOf: OrchestrationThreadShell.fields.sideChatOf,
  projectId: Schema.optionalKey(OrchestrationThreadShell.fields.projectId),
  title: Schema.optionalKey(OrchestrationThreadShell.fields.title),
  modelSelection: Schema.optionalKey(OrchestrationThreadShell.fields.modelSelection),
  runtimeMode: Schema.optionalKey(OrchestrationThreadShell.fields.runtimeMode),
  interactionMode: Schema.optionalKey(
    Schema.toType(OrchestrationThreadShell.fields.interactionMode),
  ),
  branch: Schema.optionalKey(OrchestrationThreadShell.fields.branch),
  worktreePath: Schema.optionalKey(OrchestrationThreadShell.fields.worktreePath),
  linkedPullRequest: OrchestrationThreadShell.fields.linkedPullRequest,
  additionalPullRequests: OrchestrationThreadShell.fields.additionalPullRequests,
  pullRequestDiscovery: OrchestrationThreadShell.fields.pullRequestDiscovery,
  latestTurn: Schema.optionalKey(OrchestrationThreadShell.fields.latestTurn),
  createdAt: Schema.optionalKey(OrchestrationThreadShell.fields.createdAt),
  updatedAt: Schema.optionalKey(OrchestrationThreadShell.fields.updatedAt),
  archivedAt: Schema.optionalKey(Schema.toType(OrchestrationThreadShell.fields.archivedAt)),
  settledOverride: Schema.optionalKey(
    Schema.toType(OrchestrationThreadShell.fields.settledOverride),
  ),
  settledAt: Schema.optionalKey(Schema.toType(OrchestrationThreadShell.fields.settledAt)),
  unsettledAt: OrchestrationThreadShell.fields.unsettledAt,
  toolOverrides: OrchestrationThreadShell.fields.toolOverrides,
  snoozedUntil: OrchestrationThreadShell.fields.snoozedUntil,
  snoozedAt: OrchestrationThreadShell.fields.snoozedAt,
  pinnedAt: OrchestrationThreadShell.fields.pinnedAt,
  pinOrderKey: OrchestrationThreadShell.fields.pinOrderKey,
  titleRegeneration: OrchestrationThreadShell.fields.titleRegeneration,
  session: Schema.optionalKey(OrchestrationThreadShell.fields.session),
  latestUserMessageAt: Schema.optionalKey(OrchestrationThreadShell.fields.latestUserMessageAt),
  hasPendingApprovals: Schema.optionalKey(OrchestrationThreadShell.fields.hasPendingApprovals),
  hasPendingUserInput: Schema.optionalKey(OrchestrationThreadShell.fields.hasPendingUserInput),
  hasActionableProposedPlan: Schema.optionalKey(
    OrchestrationThreadShell.fields.hasActionableProposedPlan,
  ),
  backgroundTasks: OrchestrationThreadShell.fields.backgroundTasks,
  backgroundLiveness: OrchestrationThreadShell.fields.backgroundLiveness,
  planProgress: OrchestrationThreadShell.fields.planProgress,
} satisfies Record<Exclude<keyof OrchestrationThreadShell, "id">, Schema.Top>);
export type OrchestrationThreadShellPatch = typeof OrchestrationThreadShellPatch.Type;

const ShellWireOptions = {
  compactShell: Schema.optionalKey(Schema.Boolean),
  compactIds: Schema.optionalKey(Schema.Boolean),
};
const ShellWireMarkers = {
  compactShell: Schema.optionalKey(Schema.Literal(true)),
  idTable: Schema.optionalKey(Schema.Literal(true)),
};
export const OrchestrationShellResumable = Schema.Struct({ resumable: Schema.Literal(true) });
export type OrchestrationShellResumable = typeof OrchestrationShellResumable.Type;

export const OrchestrationShellWireSnapshot = withShellWire(
  Schema.Struct({
    ...OrchestrationShellSnapshot.fields,
    ...ShellWireMarkers,
  }),
);

export const OrchestrationShellStreamEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("cursor"),
    sequence: NonNegativeInt,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.patched"),
    sequence: NonNegativeInt,
    threadId: ThreadId,
    patch: OrchestrationThreadShellPatch,
  }),
  Schema.Struct({
    kind: Schema.Literal("project-upserted"),
    compactShell: ShellWireMarkers.compactShell,
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project-removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-upserted"),
    compactShell: ShellWireMarkers.compactShell,
    sequence: NonNegativeInt,
    thread: OrchestrationThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-removed"),
    sequence: NonNegativeInt,
    threadId: ThreadId,
  }),
]);
export type OrchestrationShellStreamEvent = typeof OrchestrationShellStreamEvent.Type;

export const OrchestrationShellStreamItem = withShellWire(
  Schema.Union([
    OrchestrationSynchronized,
    Schema.Struct({ kind: Schema.Literal("snapshot-required") }),
    Schema.Struct({
      kind: Schema.Literal("snapshot"),
      snapshot: OrchestrationShellSnapshot,
      ...ShellWireMarkers,
    }),
    OrchestrationShellStreamEvent,
  ]),
);
export type OrchestrationShellStreamItem = typeof OrchestrationShellStreamItem.Type;

export const OrchestrationSubscribeShellInput = Schema.Struct({
  /** Refuse an unreplayable resume with a single item instead of sending a socket snapshot. */
  httpSnapshotFallback: Schema.optionalKey(Schema.Literal(true)),
  knownProjectIdentities: Schema.optionalKey(Schema.String),
  ...EventLogResume,
  ...ShellWireOptions,
  /** Only send field patches when the subscriber can retain and update a full row. */
  acceptShellDeltas: Schema.optionalKey(Schema.Boolean),
  /**
   * When provided, the server skips the initial full shell snapshot and instead
   * replays shell events after this sequence before streaming live events.
   * Clients that already hold a cached (or HTTP-loaded) shell snapshot pass its
   * sequence here so the subscription resumes without re-sending the entire
   * projects/threads list (overlapping events are deduped by sequence on the
   * client).
   */
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type OrchestrationSubscribeShellInput = typeof OrchestrationSubscribeShellInput.Type;

export const MAX_STREAMING_MESSAGES = 32;
const MessageOffset = Schema.Struct({
  id: MessageId,
  turnId: Schema.NullOr(TurnId),
  offset: NonNegativeInt,
});
export const OrchestrationSubscribeThreadInput = Schema.Struct({
  acceptTextDeltas: Schema.optionalKey(Schema.Boolean),
  // Older text-delta readers only understand task.progress activities.
  acceptProviderProgressDeltas: Schema.optionalKey(Schema.Boolean),
  messageOffsets: Schema.optionalKey(
    Schema.Array(MessageOffset).check(Schema.isMaxLength(MAX_STREAMING_MESSAGES)),
  ),
  ...EventLogResume,
  acceptCompactIds: Schema.optionalKey(Schema.Boolean),
  threadId: ThreadId,
  /**
   * When provided, the server skips the initial snapshot frame and instead
   * replays events after this sequence before streaming live events. Clients
   * that load the snapshot over HTTP pass the snapshot's sequence here so the
   * live subscription resumes without a gap (overlapping events are deduped by
   * sequence on the client).
   */
  afterSequence: Schema.optionalKey(NonNegativeInt),
  /** Window fallback snapshots to the latest user-anchored turns. */
  turnLimit: Schema.optionalKey(PositiveInt),
});
export type OrchestrationSubscribeThreadInput = typeof OrchestrationSubscribeThreadInput.Type;

export const OrchestrationThreadDetailWindow = Schema.Struct({
  turnLimit: Schema.optionalKey(PositiveInt),
  beforeCursor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type OrchestrationThreadDetailWindow = typeof OrchestrationThreadDetailWindow.Type;

export const OrchestrationThreadDetailPage = Schema.Struct({
  beforeCursor: Schema.NullOr(TrimmedNonEmptyString),
  hasMore: Schema.Boolean,
  snapshotSequence: NonNegativeInt,
  /** Highest event sequence applied to this thread when the page was read. */
  threadSequence: Schema.optionalKey(NonNegativeInt),
});
export type OrchestrationThreadDetailPage = typeof OrchestrationThreadDetailPage.Type;

export const OrchestrationThreadDetailSnapshot = Schema.Struct({
  eventLogId: EventLogId,
  snapshotSequence: NonNegativeInt,
  thread: OrchestrationThread,
  /** Present only for opt-in windowed reads; absent means the full history is loaded. */
  page: Schema.optional(OrchestrationThreadDetailPage),
});
export type OrchestrationThreadDetailSnapshot = typeof OrchestrationThreadDetailSnapshot.Type;

export const OrchestrationThreadWireSnapshot = withThreadWire(
  Schema.Struct({
    ...OrchestrationThreadDetailSnapshot.fields,
    idTable: ShellWireMarkers.idTable,
  }),
);

export const ProjectCreateCommand = Schema.Struct({
  type: Schema.Literal("project.create"),
  commandId: CommandId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  createdAt: IsoDateTime,
});

const ProjectWorkspaceRepairFields = {
  expectedMissingWorkspaceRoot: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
};
export const ProjectWorkspaceRepairCommand = Schema.Struct({
  type: Schema.Literal("project.workspace.repair"),
  commandId: CommandId,
  projectId: ProjectId,
  ...ProjectWorkspaceRepairFields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
const ProjectMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("project.meta.update"),
  commandId: CommandId,
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  // Absent leaves the value unchanged; null clears the project override.
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  faviconPath: Schema.optional(Schema.NullOr(ProjectFaviconPath)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
});

const ProjectDeleteCommand = Schema.Struct({
  type: Schema.Literal("project.delete"),
  commandId: CommandId,
  projectId: ProjectId,
  force: Schema.optional(Schema.Boolean),
});

const ThreadSideChatCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.side-chat.create"),
  commandId: CommandId,
  threadId: ThreadId,
  sourceThreadId: ThreadId,
  createdAt: IsoDateTime,
});

const threadTransferFields = {
  commandId: CommandId,
  threadId: ThreadId,
  sourceThreadId: ThreadId,
  sourceTurnId: TurnId,
  createdAt: IsoDateTime,
};
const ThreadForkCommand = Schema.Struct({
  type: Schema.Literal("thread.fork"),
  ...threadTransferFields,
});
const ThreadMergeBackCommand = Schema.Struct({
  type: Schema.Literal("thread.merge_back"),
  ...threadTransferFields,
});

const ThreadCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.create"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});

// A separate tag prevents older servers from decoding this as an unconditional delete.
const ThreadSideChatDiscardUnusedCommand = Schema.Struct({
  type: Schema.Literal("thread.side-chat.discard-unused"),
  commandId: CommandId,
  threadId: ThreadId,
  parentThreadId: ThreadId,
});

const ThreadDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.delete"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadArchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.archive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnarchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.unarchive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadSettleCommand = Schema.Struct({
  type: Schema.Literal("thread.settle"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnsettleCommand = Schema.Struct({
  type: Schema.Literal("thread.unsettle"),
  commandId: CommandId,
  threadId: ThreadId,
  // Commands only carry "user": activity un-settles are decided server-side
  // (the decider emits thread.unsettled(reason: "activity") events directly,
  // never through this command), so a client cannot forge the neutral reset.
  reason: Schema.Literal("user"),
});

const ThreadSnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.snooze"),
  commandId: CommandId,
  threadId: ThreadId,
  // The wake time. Event-based wake conditions (PR merged, review posted)
  // will arrive as an optional condition field alongside this; time-based
  // snooze is just the first kind of condition.
  snoozedUntil: IsoDateTime,
});

const ThreadUnsnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.unsnooze"),
  commandId: CommandId,
  threadId: ThreadId,
  // Commands only carry "user": activity wakes are decided server-side (the
  // decider emits thread.unsnoozed(reason: "activity") directly), and timer
  // wakes need no event at all — clients derive visibility from snoozedUntil,
  // so a passed wake time simply stops classifying as snoozed.
  reason: Schema.Literal("user"),
});

const ThreadPinCommand = Schema.Struct({
  type: Schema.Literal("thread.pin"),
  commandId: CommandId,
  threadId: ThreadId,
  // Initial slot in the user-arranged pinned order (see ThreadPinReorderCommand).
  // Optional: clients on pre-reorder servers omit it, and the pinned block
  // falls back to creation order for keyless threads.
  orderKey: Schema.optional(TrimmedNonEmptyString),
});

const ThreadUnpinCommand = Schema.Struct({
  type: Schema.Literal("thread.unpin"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadPinReorderCommand = Schema.Struct({
  type: Schema.Literal("thread.pin.reorder"),
  commandId: CommandId,
  threadId: ThreadId,
  // Fractional index key: pinned threads sort by plain string comparison of
  // these keys, so a drag writes one key to one thread — neighbors (possibly
  // on other servers) are never touched. Clients compute a key that sorts
  // between the dropped position's neighbors.
  orderKey: TrimmedNonEmptyString,
});

const ThreadMetaUpdateCommand = Schema.Struct({
  setSkill: Schema.optionalKey(SkillSwitch),
  setMcpServer: Schema.optionalKey(
    Schema.Struct({
      name: McpServerName,
      enabled: Schema.NullOr(Schema.Boolean),
    }),
  ),
  type: Schema.Literal("thread.meta.update"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  regenerateTitle: Schema.optional(Schema.Literal(true)),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  expectedBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  expectedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  linkedPullRequest: Schema.optional(Schema.NullOr(ThreadPullRequestTarget)),
  pullRequestLinks: Schema.optionalKey(
    Schema.Struct({
      action: Schema.Literals(["link", "unlink"]),
      targets: Schema.Array(ThreadPullRequestTarget).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(25),
      ),
    }),
  ),
}).check(
  Schema.makeFilter(
    (input) =>
      !(input.title !== undefined && input.regenerateTitle === true) ||
      "title and regenerateTitle cannot be specified together",
  ),
);

const ThreadRuntimeModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.runtime-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  createdAt: IsoDateTime,
});

const ThreadInteractionModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.interaction-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapCreateThread = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapPrepareWorktree = Schema.Struct({
  projectCwd: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  branch: Schema.optional(TrimmedNonEmptyString),
  startFromOrigin: Schema.optional(Schema.Boolean),
});

const ThreadTurnStartBootstrap = Schema.Struct({
  createThread: Schema.optional(ThreadTurnStartBootstrapCreateThread),
  prepareWorktree: Schema.optional(ThreadTurnStartBootstrapPrepareWorktree),
  runSetupScript: Schema.optional(Schema.Boolean),
});

export type ThreadTurnStartBootstrap = typeof ThreadTurnStartBootstrap.Type;

// Rolling out V2 incrementally requires rejecting unknown delivery options.
// Silently dropping a queue, restart or fresh-context request would send a
// prompt to the wrong session.
const MessageCreationSource = Schema.Literals([
  "web",
  "mobile",
  "delegation",
  "delegated_completion",
]);
const ClientMessageAttachments = Schema.Array(Schema.Union([UploadChatAttachment, ChatAttachment]));
// New checkouts always get a server-owned directory. Only an existing
// checkout can name a path, which must match its Git branch.
export const WorktreeLaunchStrategy = Schema.Struct({
  type: Schema.Literal("worktree"),
  baseRef: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
  startFromOrigin: Schema.optionalKey(Schema.Boolean),
});
export type WorktreeLaunchStrategy = typeof WorktreeLaunchStrategy.Type;
export const ThreadLaunchWorkspaceStrategy = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    branch: TrimmedNonEmptyString,
    worktreePath: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  WorktreeLaunchStrategy,
]);
export type ThreadLaunchWorkspaceStrategy = typeof ThreadLaunchWorkspaceStrategy.Type;
const DeferredThreadLaunch = Schema.Struct({
  type: Schema.Literal("defer_start"),
  createThread: ThreadTurnStartBootstrapCreateThread.mapFields(
    ({ branch: _, worktreePath: __, ...rest }) => rest,
  ),
  workspaceStrategy: ThreadLaunchWorkspaceStrategy,
  runSetupScript: Schema.Boolean,
});
export const OrchestrationV2MessageDispatch = Schema.Struct({
  // Bind both queued messages to the completed turn the user reviewed.
  compactBeforeSend: Schema.optionalKey(TurnId),
  freshContext: Schema.optionalKey(Schema.Boolean),
  type: Schema.Literal("message.dispatch"),
  createdBy: Schema.Literals(["user", "agent"]),
  creationSource: MessageCreationSource,
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  sourcePlanRef: Schema.optional(SourceProposedPlanReference),
  dispatchMode: Schema.Union([
    Schema.Struct({ type: Schema.Literals(["start_immediately", "queue_after_active"]) }),
    Schema.Struct({
      type: Schema.Literal("restart_active"),
      targetTurnId: TurnId,
      sourceProviderInstanceId: Schema.optionalKey(ProviderInstanceId),
    }).annotate({
      parseOptions: { onExcessProperty: "error" },
    }),
    Schema.Struct({ type: Schema.Literal("restart_active"), targetRunId: RunId }).annotate({
      parseOptions: { onExcessProperty: "error" },
    }),
    Schema.Struct({ type: Schema.Literal("steer_active"), targetRunId: RunId }).annotate({
      parseOptions: { onExcessProperty: "error" },
    }),
    // Existing thread snapshots expose the provider turn. The server binds it
    // to the owning run in the transaction that accepts the message.
    Schema.Struct({ type: Schema.Literal("steer_active"), targetTurnId: TurnId }).annotate({
      parseOptions: { onExcessProperty: "error" },
    }),
    DeferredThreadLaunch,
  ]),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2MessageDispatch = typeof OrchestrationV2MessageDispatch.Type;

// The server persists inline uploads before entering the orchestration engine.
// Durable commands and events only carry references to stored attachments.
const ClientMessageDispatch = Schema.Struct({
  ...OrchestrationV2MessageDispatch.fields,
  createdBy: Schema.Literal("user"),
  creationSource: Schema.Literals(["web", "mobile"]),
  attachments: ClientMessageAttachments,
}).annotate({ parseOptions: { onExcessProperty: "error" } });

export const ThreadTurnStartCommand = Schema.Struct({
  freshContext: Schema.optionalKey(Schema.Boolean),
  type: Schema.Literal("thread.turn.start"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

const ClientThreadTurnStartCommand = Schema.Struct({
  freshContext: Schema.optionalKey(Schema.Boolean),
  type: Schema.Literal("thread.turn.start"),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: ClientMessageAttachments,
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

const ModelSelectionCommandFields = {
  commandId: CommandId,
  threadId: ThreadId,
  modelSelection: ModelSelection,
};
const WorkspaceMoveFields = {
  projectId: ProjectId,
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  expectedProjectId: ProjectId,
  expectedWorktreePath: Schema.NullOr(TrimmedNonEmptyString),
};
export const OrchestrationV2ThreadWorkspaceMove = Schema.Struct({
  type: Schema.Literal("thread.workspace.move"),
  commandId: CommandId,
  threadId: ThreadId,
  ...WorkspaceMoveFields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2ThreadWorkspaceMove = typeof OrchestrationV2ThreadWorkspaceMove.Type;

export const OrchestrationV2ThreadModelSelectionSet = Schema.Struct({
  type: Schema.Literal("thread.model-selection.set"),
  ...ModelSelectionCommandFields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2ThreadModelSelectionSet =
  typeof OrchestrationV2ThreadModelSelectionSet.Type;
export const OrchestrationV2ProviderSwitch = Schema.Struct({
  type: Schema.Literal("provider.switch"),
  ...ModelSelectionCommandFields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2ProviderSwitch = typeof OrchestrationV2ProviderSwitch.Type;

// Omitted fields keep the admitted selection and files. An explicit empty
// list clears the files. The provider instance is fixed at admission.
const queuedRunEditFields = {
  type: Schema.Literal("queued-run.edit"),
  modelSelection: Schema.optional(ModelSelection),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
  text: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
};
const hasQueuedContent = Schema.makeFilter(
  (input: { readonly text: string; readonly attachments?: readonly unknown[] | undefined }) =>
    !!input.text.trim() ||
    !!input.attachments?.length ||
    "A queued message needs text or an attachment.",
);
const ClientQueuedRunEdit = Schema.Struct({
  ...queuedRunEditFields,
  attachments: Schema.optional(
    ClientMessageAttachments.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
})
  .check(hasQueuedContent)
  .annotate({ parseOptions: { onExcessProperty: "error" } });
export const OrchestrationV2QueuedRunEdit = Schema.Struct({
  ...queuedRunEditFields,
  attachments: Schema.optional(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  // Only the server normalizer can attest fresh copies. Never accept this on the wire.
  attachmentClaims: Schema.optionalKey(
    Schema.Struct({
      sourceHash: Schema.String,
      ids: Schema.Array(ChatAttachmentId),
    }),
  ),
})
  .check(hasQueuedContent)
  .annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2QueuedRunEdit = typeof OrchestrationV2QueuedRunEdit.Type;

const WaitingRunMove = Schema.Struct({
  runId: RunId,
  beforeRunId: Schema.NullOr(RunId),
});
export const OrchestrationV2QueuedRunReorder = Schema.Struct({
  type: Schema.Literal("queued-run.reorder"),
  commandId: CommandId,
  threadId: ThreadId,
  ...WaitingRunMove.fields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2QueuedRunReorder = typeof OrchestrationV2QueuedRunReorder.Type;

const queueCommandFields = { commandId: CommandId, threadId: ThreadId };
export const OrchestrationV2QueuedRunStart = Schema.Struct({
  type: Schema.Literal("queued-run.start"),
  ...queueCommandFields,
  runId: RunId,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const OrchestrationV2RunResume = Schema.Struct({
  native: Schema.optionalKey(Schema.Literal(true)),
  type: Schema.Literal("run.resume"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const OrchestrationV2PreparedRunRetry = Schema.Struct({
  type: Schema.Literal("prepared-run.retry"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const OrchestrationV2QueueResume = Schema.Struct({
  type: Schema.Literal("queue.resume"),
  ...queueCommandFields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });

const promoteQueuedFields = {
  type: Schema.Literal("queued-message.promote-to-steer"),
  commandId: CommandId,
  threadId: ThreadId,
  queuedRunId: RunId,
  unattended: Schema.optionalKey(Schema.Boolean),
};
export const OrchestrationV2PromoteQueuedMessage = Schema.Union([
  Schema.Struct({ ...promoteQueuedFields, targetRunId: RunId }).annotate({
    parseOptions: { onExcessProperty: "error" },
  }),
  Schema.Struct({ ...promoteQueuedFields, targetTurnId: TurnId }).annotate({
    parseOptions: { onExcessProperty: "error" },
  }),
]);
export type OrchestrationV2PromoteQueuedMessage = typeof OrchestrationV2PromoteQueuedMessage.Type;

export const OrchestrationV2QueuedRunCancel = Schema.Struct({
  type: Schema.Literal("queued-run.cancel"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2QueuedRunCancel = typeof OrchestrationV2QueuedRunCancel.Type;

export const OrchestrationV2RunInterrupt = Schema.Struct({
  type: Schema.Literal("run.interrupt"),
  holdQueue: Schema.optionalKey(Schema.Boolean),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
  reason: Schema.optional(Schema.String),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type OrchestrationV2RunInterrupt = typeof OrchestrationV2RunInterrupt.Type;

const ThreadTurnInterruptCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.interrupt"),
  holdQueue: Schema.optionalKey(Schema.Boolean),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadApprovalRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.approval.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.user-input.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

const ThreadCheckpointRevertCommand = Schema.Struct({
  type: Schema.Literal("thread.checkpoint.revert"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadSessionStopCommand = Schema.Struct({
  type: Schema.Literal("thread.session.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
  // Settle-cleanup stops are conditional: the decider drops the stop if the
  // thread was re-engaged (unsettled, session starting/running, or a queued
  // turn start) between the settle and this command. Guarding in the decider
  // closes the race a post-settle snapshot read cannot: commands are decided
  // serially against the authoritative read model.
  onlyIfSettled: Schema.optional(Schema.Boolean),
  onlyIfArchived: Schema.optionalKey(Schema.Boolean),
});

const DispatchableClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectWorkspaceRepairCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadForkCommand,
  ThreadMergeBackCommand,
  ThreadSideChatCreateCommand,
  ThreadSideChatDiscardUnusedCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadPinCommand,
  ThreadUnpinCommand,
  ThreadPinReorderCommand,
  ThreadMetaUpdateCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  OrchestrationV2MessageDispatch,
  ThreadTurnStartCommand,
  OrchestrationV2ThreadWorkspaceMove,
  OrchestrationV2ThreadModelSelectionSet,
  OrchestrationV2ProviderSwitch,
  OrchestrationV2QueuedRunEdit,
  OrchestrationV2QueuedRunReorder,
  OrchestrationV2RunResume,
  OrchestrationV2PreparedRunRetry,
  OrchestrationV2QueueResume,
  OrchestrationV2QueuedRunStart,
  OrchestrationV2QueuedRunCancel,
  OrchestrationV2PromoteQueuedMessage,
  OrchestrationV2RunInterrupt,
  ThreadTurnInterruptCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadSessionStopCommand,
]);
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommand.Type;

export const ClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectWorkspaceRepairCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadForkCommand,
  ThreadMergeBackCommand,
  ThreadSideChatCreateCommand,
  ThreadSideChatDiscardUnusedCommand,
  ThreadDeleteCommand,
  ThreadArchiveCommand,
  ThreadUnarchiveCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadPinCommand,
  ThreadUnpinCommand,
  ThreadPinReorderCommand,
  ThreadMetaUpdateCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ClientMessageDispatch,
  ClientThreadTurnStartCommand,
  OrchestrationV2ThreadWorkspaceMove,
  OrchestrationV2ThreadModelSelectionSet,
  OrchestrationV2ProviderSwitch,
  ClientQueuedRunEdit,
  OrchestrationV2QueuedRunReorder,
  OrchestrationV2RunResume,
  OrchestrationV2PreparedRunRetry,
  OrchestrationV2QueueResume,
  OrchestrationV2QueuedRunStart,
  OrchestrationV2QueuedRunCancel,
  OrchestrationV2PromoteQueuedMessage,
  OrchestrationV2RunInterrupt,
  ThreadTurnInterruptCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadSessionStopCommand,
]);
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommand.Type;

export const ThreadTurnStartRequestedPayload = Schema.Struct({
  compactBeforeSend: Schema.optionalKey(TurnId),
  // Only a server-created worktree continuation may include the unfinished caller.
  worktreeHandoffTurnId: Schema.optionalKey(TurnId),
  freshContext: Schema.optionalKey(Schema.Boolean),
  // A command may have to wait even when the client requested immediate
  // delivery. Retain its original identity for retries after queue release.
  // A starting run has no provider turn ID. Older clients see an ordinary queued request.
  steerWhenReadyRunId: Schema.optionalKey(RunId),
  queuedFrom: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("start_immediately") }),
      Schema.Struct({
        type: Schema.Literal("steer_active"),
        steerTargetRunId: RunId,
        turnId: TurnId,
      }),
    ]),
  ),
  deferredLaunch: Schema.optionalKey(
    Schema.Struct({
      continueFrom: Schema.optionalKey(Schema.Literals(["worktree", "setup", "uncertain"])),
      projectId: ProjectId,
      projectRoot: TrimmedNonEmptyString,
      workspaceStrategy: ThreadLaunchWorkspaceStrategy,
      runSetupScript: Schema.Boolean,
    }),
  ),
  nativeContinuation: Schema.optionalKey(Schema.Literal(true)),
  manualContinuationOfRunId: Schema.optionalKey(RunId),
  preparationRetry: Schema.optionalKey(Schema.Literal(true)),
  queueAfterActive: Schema.optionalKey(Schema.Literal(true)),
  releasedRunId: Schema.optionalKey(RunId),
  restartAttemptOrdinal: Schema.optionalKey(PositiveInt),
  recoveredAnswer: Schema.optionalKey(Schema.Literal(true)),
  creationSource: Schema.optionalKey(MessageCreationSource),
  threadId: ThreadId,
  messageId: MessageId,
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  createdAt: IsoDateTime,
});

// The server releases only a committed waiting request. Clients cannot
// supply the original payload or skip the queue through this command.
const ReleaseQueuedTurnCommand = Schema.Struct({
  type: Schema.Literal("thread.queued-turn.release"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
  request: ThreadTurnStartRequestedPayload,
});

const ThreadSessionSetCommand = Schema.Struct({
  reconcileAfterRestart: Schema.optionalKey(Schema.Literal(true)),
  unsentWorkspaceRun: Schema.optionalKey(
    Schema.Struct({ runId: RunId, requestSequence: PositiveInt }),
  ),
  missingClaudeSessionId: Schema.optionalKey(TrimmedNonEmptyString),
  backgroundWake: Schema.optionalKey(ProviderBackgroundWake),
  nativeForkPoint: Schema.optionalKey(NativeForkPoint),
  completedTurnId: Schema.optionalKey(TurnId),
  readSteerIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  unreadSteers: Schema.optionalKey(
    Schema.Struct({
      turnId: TurnId,
      completed: Schema.Boolean,
      messageIds: Schema.Array(TrimmedNonEmptyString),
    }),
  ),
  type: Schema.Literal("thread.session.set"),
  commandId: CommandId,
  threadId: ThreadId,
  session: OrchestrationSession,
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantDeltaCommand = Schema.Struct({
  type: Schema.Literal("thread.message.assistant.delta"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  delta: Schema.String,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantCompleteCommand = Schema.Struct({
  withdrawn: Schema.optionalKey(Schema.Literal(true)),
  correctedText: Schema.optionalKey(Schema.String),
  type: Schema.Literal("thread.message.assistant.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadProposedPlanUpsertCommand = Schema.Struct({
  type: Schema.Literal("thread.proposed-plan.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
  createdAt: IsoDateTime,
});

const ThreadTurnDiffCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.diff.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: TurnId,
  completedAt: IsoDateTime,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  checkpointWorkspace: Schema.optional(OrchestrationCheckpointWorkspace),
  assistantMessageId: Schema.optional(MessageId),
  checkpointTurnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadActivityAppendCommand = Schema.Struct({
  type: Schema.Literal("thread.activity.append"),
  commandId: CommandId,
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
  createdAt: IsoDateTime,
});

const ThreadRevertCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.revert.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadTitleRegenerationCompleteCommand = Schema.Struct({
  type: Schema.Literal("thread.title.regeneration.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: CommandId,
  title: Schema.optional(TrimmedNonEmptyString),
});

// Only the workspace worker may mark an unclaimed request as retryable.
const PreparedRunFailCommand = Schema.Struct({
  type: Schema.Literal("prepared-run.fail"),
  commandId: CommandId,
  threadId: ThreadId,
  runId: RunId,
  requestSequence: Schema.Int,
  branch: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  session: OrchestrationSession,
  createdAt: IsoDateTime,
});

export const ThreadMessageSentPayload = Schema.Struct({
  withdrawn: Schema.optionalKey(Schema.Literal(true)),
  restart: Schema.optionalKey(
    Schema.Struct({
      targetRunId: RunId,
      turnId: TurnId,
      sourceProviderInstanceId: Schema.optionalKey(ProviderInstanceId),
      creationSource: MessageCreationSource,
      modelSelection: Schema.optional(ModelSelection),
    }),
  ),
  steerTargetRunId: Schema.optionalKey(RunId),
  steerModelSelection: Schema.optionalKey(ModelSelection),
  promotedRunId: Schema.optionalKey(RunId),
  unattendedPromotion: Schema.optionalKey(Schema.Boolean),
  editedQueuedRunId: Schema.optionalKey(RunId),
  editedQueuedAttachmentsHash: Schema.optionalKey(Schema.String),
  editedQueuedModelSelection: Schema.optionalKey(ModelSelection),
  queueAfterActive: Schema.optionalKey(Schema.Literal(true)),
  threadId: ThreadId,
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const InternalOrchestrationCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("thread.pull-request.snapshot"),
    commandId: CommandId,
    threadId: ThreadId,
    updates: Schema.Array(
      Schema.Struct({
        projectId: ProjectId,
        expectedUrl: TrimmedNonEmptyString,
        expectedLinkedAt: Schema.NullOr(IsoDateTime),
        expectedSyncedAt: Schema.NullOr(IsoDateTime),
        branch: Schema.Boolean,
        snapshot: ThreadPullRequestSnapshot,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request.sync"),
    commandId: CommandId,
    threadId: ThreadId,
    projectId: ProjectId,
    workspaceRoot: TrimmedNonEmptyString,
    worktreePath: Schema.NullOr(TrimmedNonEmptyString),
    branch: TrimmedNonEmptyString,
    expectedUrl: Schema.NullOr(TrimmedNonEmptyString),
    branchPullRequest: Schema.NullOr(ThreadPullRequestTarget),
  }),
  PreparedRunFailCommand,
  ReleaseQueuedTurnCommand,
  ThreadSessionSetCommand,
  ThreadMessageAssistantDeltaCommand,
  ThreadMessageAssistantCompleteCommand,
  ThreadProposedPlanUpsertCommand,
  ThreadTurnDiffCompleteCommand,
  ThreadActivityAppendCommand,
  ThreadRevertCompleteCommand,
  ThreadTitleRegenerationCompleteCommand,
]);
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommand.Type;

export const OrchestrationCommand = Schema.Union([
  DispatchableClientOrchestrationCommand,
  InternalOrchestrationCommand,
]);
export type OrchestrationCommand = typeof OrchestrationCommand.Type;

export const OrchestrationEventType = Schema.Literals([
  "project.created",
  "project.meta-updated",
  "project.deleted",
  "thread.created",
  "thread.deleted",
  "thread.archived",
  "thread.unarchived",
  "thread.settled",
  "thread.unsettled",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.pinned",
  "thread.unpinned",
  "thread.pin-reordered",
  "thread.meta-updated",
  "thread.runtime-mode-set",
  "thread.interaction-mode-set",
  "thread.message-sent",
  "thread.turn-start-requested",
  "thread.turn-interrupt-requested",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
  "thread.checkpoint-revert-requested",
  "thread.reverted",
  "thread.session-stop-requested",
  "thread.session-set",
  "thread.proposed-plan-upserted",
  "thread.turn-diff-completed",
  "thread.activity-appended",
]);
export type OrchestrationEventType = typeof OrchestrationEventType.Type;

export const OrchestrationAggregateKind = Schema.Literals(["project", "thread"]);
export type OrchestrationAggregateKind = typeof OrchestrationAggregateKind.Type;
export const OrchestrationActorKind = Schema.Literals(["client", "server", "provider"]);

export const ProjectCreatedPayload = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  faviconPath: Schema.optional(Schema.NullOr(ProjectFaviconPath)),
  scripts: Schema.Array(ProjectScript),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ProjectMetaUpdatedPayload = Schema.Struct({
  workspaceRepair: Schema.optionalKey(Schema.Struct(ProjectWorkspaceRepairFields)),
  projectId: ProjectId,
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  faviconPath: Schema.optional(Schema.NullOr(ProjectFaviconPath)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  updatedAt: IsoDateTime,
});

export const ProjectDeletedPayload = Schema.Struct({
  projectId: ProjectId,
  deletedAt: IsoDateTime,
});

export const ThreadCreatedPayload = Schema.Struct({
  sideChatOf: Schema.optional(ThreadSideChatSource),
  forkedFrom: Schema.optional(ThreadForkSource),
  linkedPullRequest: Schema.optional(ThreadLinkedPullRequest),
  additionalPullRequests: Schema.optional(Schema.NullOr(Schema.Array(ThreadLinkedPullRequest))),
  pullRequestDiscovery: Schema.optional(Schema.NullOr(ThreadPullRequestDiscovery)),
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadDeletedPayload = Schema.Struct({
  threadId: ThreadId,
  deletedAt: IsoDateTime,
});

export const ThreadArchivedPayload = Schema.Struct({
  threadId: ThreadId,
  archivedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnarchivedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadSettledPayload = Schema.Struct({
  threadId: ThreadId,
  settledAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnsettledPayload = Schema.Struct({
  threadId: ThreadId,
  reason: Schema.Literals(["user", "activity"]),
  updatedAt: IsoDateTime,
});

export const ThreadSnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
  snoozedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnsnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  // user: explicit "wake now". activity: real work arrived (user message /
  // session coming alive) and the decider cleared the snooze — mirrors
  // thread.unsettled's activity resets. Timer wakes emit no event: clients
  // derive them from snoozedUntil passing.
  reason: Schema.Literals(["user", "activity"]),
  updatedAt: IsoDateTime,
});

export const ThreadPinnedPayload = Schema.Struct({
  threadId: ThreadId,
  pinnedAt: IsoDateTime,
  // Absent on re-pins of an already-pinned thread (the existing key wins)
  // and on pins from clients that predate reordering.
  pinOrderKey: Schema.optional(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});

export const ThreadUnpinnedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadPinReorderedPayload = Schema.Struct({
  threadId: ThreadId,
  orderKey: TrimmedNonEmptyString,
  updatedAt: IsoDateTime,
});

export const ThreadMetaUpdatedPayload = Schema.Struct({
  toolOverrides: Schema.optional(ThreadToolOverrides),
  // Keep the original request for receipt comparison, even if realpath resolved a symlink.
  workspaceMove: Schema.optionalKey(Schema.Struct(WorkspaceMoveFields)),
  providerSwitch: Schema.optionalKey(Schema.Literal(true)),
  queueRelease: Schema.optionalKey(Schema.Struct({ runId: Schema.optionalKey(RunId) })),
  queueMove: Schema.optionalKey(WaitingRunMove),
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  /** Intent marker consumed by the title-generation reactor. Keeping this on
      the existing event lets older clients safely ignore the new field. */
  regenerateTitle: Schema.optional(Schema.Literal(true)),
  /** Title at request time, used to avoid overwriting a later manual rename. */
  previousTitle: Schema.optional(TrimmedNonEmptyString),
  /** Pending state shared with clients. Null clears a matching request. */
  titleRegeneration: Schema.optional(Schema.NullOr(ThreadTitleRegeneration)),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  linkedPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  additionalPullRequests: Schema.optional(Schema.NullOr(Schema.Array(ThreadLinkedPullRequest))),
  pullRequestDiscovery: Schema.optional(Schema.NullOr(ThreadPullRequestDiscovery)),
  updatedAt: IsoDateTime,
});

export const ThreadRuntimeModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  updatedAt: IsoDateTime,
});

export const ThreadInteractionModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  updatedAt: IsoDateTime,
});

export const ThreadTurnInterruptRequestedPayload = Schema.Struct({
  holdQueue: Schema.optionalKey(Schema.Boolean),
  /** An unsent message, cancelled in the command transaction without a provider interrupt. */
  queuedMessageId: Schema.optionalKey(MessageId),
  /** Restore the legacy single pending turn on replay when the newest send is cancelled. */
  restoredPendingStart: Schema.optionalKey(
    Schema.Struct({
      messageId: MessageId,
      requestedAt: IsoDateTime,
      sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
    }),
  ),
  runId: Schema.optionalKey(RunId),
  reason: Schema.optionalKey(Schema.String),
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

export const ThreadApprovalResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  createdAt: IsoDateTime,
});

const ThreadUserInputResponseRequestedPayload = Schema.Struct({
  asMessage: Schema.optionalKey(Schema.Literal(true)),
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
});

export const ThreadCheckpointRevertRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

export const ThreadRevertedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
});

export const ThreadSessionStopRequestedPayload = Schema.Struct({
  // Fence archive cleanup against an unarchive before the provider handles it.
  archivedAt: Schema.optionalKey(IsoDateTime),
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

export const ThreadSessionSetPayload = Schema.Struct({
  backgroundWake: Schema.optionalKey(ProviderBackgroundWake),
  nativeResumeRunId: Schema.optionalKey(RunId),
  resumableRunId: Schema.optionalKey(RunId),
  failedPreparationRunId: Schema.optionalKey(RunId),
  holdQueue: Schema.optionalKey(Schema.Boolean),
  threadId: ThreadId,
  session: OrchestrationSession,
});

export const ThreadProposedPlanUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
});

export const ThreadTurnDiffCompletedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  checkpointWorkspace: Schema.optional(OrchestrationCheckpointWorkspace),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});

export const ThreadActivityAppendedPayload = Schema.Struct({
  mergeBack: Schema.optional(Schema.Struct({ threadId: ThreadId, turnId: TurnId })),
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
});

/** Optional attribution for commands from clients that identify themselves. */
export const OrchestrationClientOrigin = Schema.Struct({
  surface: Schema.optional(ClientSurface),
  appVersion: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationClientOrigin = typeof OrchestrationClientOrigin.Type;

export const DelegatedTaskOrigin = Schema.Struct({
  notifyAfter: Schema.optionalKey(NonNegativeInt),
  parentThreadId: ThreadId,
  parentRunId: RunId,
  providerInstanceId: ProviderInstanceId,
  fingerprint: TrimmedNonEmptyString,
  role: Schema.Literals(["general", "implementation", "research", "review", "design", "test"]),
});
export type DelegatedTaskOrigin = typeof DelegatedTaskOrigin.Type;

export const PeerAnswer = Schema.Struct({
  questionId: EventId,
  clientId: TrimmedNonEmptyString,
  taskId: TrimmedNonEmptyString,
});
export type PeerAnswer = typeof PeerAnswer.Type;

export const DelegatedAnswer = Schema.Struct({
  questionId: EventId,
  parentThreadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
});
export type DelegatedAnswer = typeof DelegatedAnswer.Type;

export const DelegatedCompletion = Schema.Struct({
  questionIds: Schema.optionalKey(Schema.NonEmptyArray(EventId)),
  parentRunId: RunId,
  providerInstanceId: ProviderInstanceId,
  taskIds: Schema.NonEmptyArray(TrimmedNonEmptyString),
});
export type DelegatedCompletion = typeof DelegatedCompletion.Type;

export const OrchestrationEventMetadata = Schema.Struct({
  peerAnswer: Schema.optionalKey(PeerAnswer),
  delegatedAnswer: Schema.optionalKey(DelegatedAnswer),
  delegatedCompletion: Schema.optionalKey(DelegatedCompletion),
  delegatedTask: Schema.optionalKey(DelegatedTaskOrigin),
  origin: Schema.optional(OrchestrationClientOrigin),
  providerTurnId: Schema.optional(TrimmedNonEmptyString),
  providerItemId: Schema.optional(ProviderItemId),
  adapterKey: Schema.optional(TrimmedNonEmptyString),
  requestId: Schema.optional(ApprovalRequestId),
  ingestedAt: Schema.optional(IsoDateTime),
});
export type OrchestrationEventMetadata = typeof OrchestrationEventMetadata.Type;

const EventBaseFields = {
  sequence: NonNegativeInt,
  eventId: EventId,
  aggregateKind: OrchestrationAggregateKind,
  aggregateId: Schema.Union([ProjectId, ThreadId]),
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  metadata: OrchestrationEventMetadata,
} as const;

export const OrchestrationEvent = Schema.Union([
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.created"),
    payload: ProjectCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.meta-updated"),
    payload: ProjectMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.deleted"),
    payload: ProjectDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.created"),
    payload: ThreadCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.deleted"),
    payload: ThreadDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.archived"),
    payload: ThreadArchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unarchived"),
    payload: ThreadUnarchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.settled"),
    payload: ThreadSettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsettled"),
    payload: ThreadUnsettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.snoozed"),
    payload: ThreadSnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsnoozed"),
    payload: ThreadUnsnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pinned"),
    payload: ThreadPinnedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unpinned"),
    payload: ThreadUnpinnedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pin-reordered"),
    payload: ThreadPinReorderedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.meta-updated"),
    payload: ThreadMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.runtime-mode-set"),
    payload: ThreadRuntimeModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.interaction-mode-set"),
    payload: ThreadInteractionModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.message-sent"),
    payload: ThreadMessageSentPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-start-requested"),
    payload: ThreadTurnStartRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-interrupt-requested"),
    payload: ThreadTurnInterruptRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.approval-response-requested"),
    payload: ThreadApprovalResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.user-input-response-requested"),
    payload: ThreadUserInputResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.checkpoint-revert-requested"),
    payload: ThreadCheckpointRevertRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.reverted"),
    payload: ThreadRevertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-stop-requested"),
    payload: ThreadSessionStopRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-set"),
    payload: ThreadSessionSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.proposed-plan-upserted"),
    payload: ThreadProposedPlanUpsertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-diff-completed"),
    payload: ThreadTurnDiffCompletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.activity-appended"),
    payload: ThreadActivityAppendedPayload,
  }),
]);
export type OrchestrationEvent = typeof OrchestrationEvent.Type;

// Wire only. Offsets count UTF-16 code units in the previously delivered body.
const TextDeltaFields = {
  kind: Schema.Literal("text-delta"),
  sequence: NonNegativeInt,
  offset: NonNegativeInt,
  chunk: Schema.String,
  occurredAt: IsoDateTime,
};
export const OrchestrationV2ThreadTextDelta = Schema.Union([
  Schema.Struct({
    ...TextDeltaFields,
    target: Schema.Literal("message"),
    id: MessageId,
    done: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    ...TextDeltaFields,
    target: Schema.Literal("plan"),
    id: OrchestrationProposedPlanId,
    updatedAt: Schema.optionalKey(IsoDateTime),
  }),
  Schema.Struct({
    ...TextDeltaFields,
    target: Schema.Literal("turn-item"),
    id: EventId,
    activitySequence: Schema.optionalKey(NonNegativeInt),
    createdAt: Schema.optionalKey(IsoDateTime),
  }),
]);
export type OrchestrationV2ThreadTextDelta = typeof OrchestrationV2ThreadTextDelta.Type;

export const OrchestrationThreadStreamItem = withThreadWire(
  Schema.Union([
    OrchestrationV2ThreadTextDelta,
    OrchestrationSynchronized,
    Schema.Struct({ kind: Schema.Literal("thread-missing") }),
    Schema.Struct({
      kind: Schema.Literal("snapshot"),
      snapshot: OrchestrationThreadDetailSnapshot,
      idTable: ShellWireMarkers.idTable,
    }),
    Schema.Struct({
      kind: Schema.Literal("event"),
      event: OrchestrationEvent,
    }),
  ]),
);
export type OrchestrationThreadStreamItem = typeof OrchestrationThreadStreamItem.Type;

export const OrchestrationCommandReceiptStatus = Schema.Literals(["accepted", "rejected"]);
export type OrchestrationCommandReceiptStatus = typeof OrchestrationCommandReceiptStatus.Type;

export const TurnCountRange = Schema.Struct({
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (input) =>
      input.fromTurnCount <= input.toTurnCount ||
      new SchemaIssue.InvalidValue(Option.some(input.fromTurnCount), {
        message: "fromTurnCount must be less than or equal to toTurnCount",
      }),
    { identifier: "OrchestrationTurnDiffRange" },
  ),
);

export const ThreadTurnDiff = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    diff: Schema.String,
  }),
  { unsafePreserveChecks: true },
);

export const ProviderSessionRuntimeStatus = Schema.Literals([
  "starting",
  "running",
  "stopped",
  "error",
]);
export type ProviderSessionRuntimeStatus = typeof ProviderSessionRuntimeStatus.Type;

const ProjectionThreadTurnStatus = Schema.Literals([
  "running",
  "completed",
  "interrupted",
  "error",
]);
export type ProjectionThreadTurnStatus = typeof ProjectionThreadTurnStatus.Type;

const ProjectionCheckpointRow = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type ProjectionCheckpointRow = typeof ProjectionCheckpointRow.Type;

export const ProjectionPendingApprovalStatus = Schema.Literals(["pending", "resolved"]);
export type ProjectionPendingApprovalStatus = typeof ProjectionPendingApprovalStatus.Type;

export const ProjectionPendingApprovalDecision = Schema.NullOr(ProviderApprovalDecision);
export type ProjectionPendingApprovalDecision = typeof ProjectionPendingApprovalDecision.Type;

export const DispatchResult = Schema.Struct({
  sequence: NonNegativeInt,
});
export type DispatchResult = typeof DispatchResult.Type;

export const OrchestrationGetTurnDiffInput = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
  }),
  { unsafePreserveChecks: true },
);
export type OrchestrationGetTurnDiffInput = typeof OrchestrationGetTurnDiffInput.Type;

export const OrchestrationGetTurnDiffResult = ThreadTurnDiff;
export type OrchestrationGetTurnDiffResult = typeof OrchestrationGetTurnDiffResult.Type;

export const OrchestrationGetFullThreadDiffInput = Schema.Struct({
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
});
export type OrchestrationGetFullThreadDiffInput = typeof OrchestrationGetFullThreadDiffInput.Type;

export const OrchestrationGetFullThreadDiffResult = ThreadTurnDiff;
export type OrchestrationGetFullThreadDiffResult = typeof OrchestrationGetFullThreadDiffResult.Type;

export const OrchestrationGetWorkflowScriptInput = Schema.Struct({
  threadId: ThreadId,
  /** Absolute path from the workflow's runHandles.scriptPath. The server
   * re-derives containment; the client value is a hint, never trusted. */
  scriptPath: TrimmedNonEmptyString,
});
export type OrchestrationGetWorkflowScriptInput = typeof OrchestrationGetWorkflowScriptInput.Type;

export const OrchestrationGetWorkflowScriptResult = Schema.Struct({
  scriptPath: TrimmedNonEmptyString,
  contents: Schema.String,
  truncated: Schema.Boolean,
});
export type OrchestrationGetWorkflowScriptResult = typeof OrchestrationGetWorkflowScriptResult.Type;

const WORKFLOW_SCRIPT_ERROR_MESSAGES = {
  "invalid-path": "Workflow scripts must be absolute .js paths.",
  "root-unavailable": "Script root unavailable.",
  "not-found": "Script not found.",
  "outside-root": "Script path is outside the workflow scripts root.",
  "not-js": "Resolved script is not a .js file.",
  "not-regular-file": "Script is not a regular file.",
  "changed-during-read": "Script changed between resolution and open.",
  "read-failed": "Script read failed.",
} as const;

export class OrchestrationGetWorkflowScriptError extends Schema.TaggedErrorClass<OrchestrationGetWorkflowScriptError>()(
  "OrchestrationGetWorkflowScriptError",
  {
    reason: Schema.Literals([
      "invalid-path",
      "root-unavailable",
      "not-found",
      "outside-root",
      "not-js",
      "not-regular-file",
      "changed-during-read",
      "read-failed",
    ]),
    scriptPath: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return WORKFLOW_SCRIPT_ERROR_MESSAGES[this.reason];
  }
}
// Live provider controls bind to one task launch. Never replay a stop
// against a replacement SDK process that reused the same task ID.
export const StopSubagentInput = Schema.Struct({
  delegated: Schema.optionalKey(Schema.Literal(true)),
  threadId: ThreadId,
  taskId: TrimmedNonEmptyString,
  launchId: EventId,
});
export type StopSubagentInput = typeof StopSubagentInput.Type;
export const StopSubagentResult = Schema.Literals([
  "cancelled",
  "completed",
  "failed",
  "pending",
  "unavailable",
  "unconfirmed",
]);
export type StopSubagentResult = typeof StopSubagentResult.Type;

export const OrchestrationRpcSchemas = {
  dispatchCommand: {
    input: ClientOrchestrationCommand,
    output: DispatchResult,
  },
  stopSubagent: { input: StopSubagentInput, output: StopSubagentResult },
  getWorkflowScript: {
    input: OrchestrationGetWorkflowScriptInput,
    output: OrchestrationGetWorkflowScriptResult,
  },
  getTurnDiff: {
    input: OrchestrationGetTurnDiffInput,
    output: OrchestrationGetTurnDiffResult,
  },
  getFullThreadDiff: {
    input: OrchestrationGetFullThreadDiffInput,
    output: OrchestrationGetFullThreadDiffResult,
  },
  getArchivedShellSnapshot: {
    input: Schema.Struct(ShellWireOptions),
    output: OrchestrationShellWireSnapshot,
  },
  subscribeThread: {
    input: OrchestrationSubscribeThreadInput,
    output: OrchestrationThreadStreamItem,
  },
  subscribeShell: {
    input: OrchestrationSubscribeShellInput,
    output: OrchestrationShellStreamItem,
  },
} as const;

export class OrchestrationGetSnapshotError extends Schema.TaggedErrorClass<OrchestrationGetSnapshotError>()(
  "OrchestrationGetSnapshotError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class OrchestrationDispatchCommandError extends Schema.TaggedErrorClass<OrchestrationDispatchCommandError>()(
  "OrchestrationDispatchCommandError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class OrchestrationGetTurnDiffError extends Schema.TaggedErrorClass<OrchestrationGetTurnDiffError>()(
  "OrchestrationGetTurnDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class OrchestrationGetFullThreadDiffError extends Schema.TaggedErrorClass<OrchestrationGetFullThreadDiffError>()(
  "OrchestrationGetFullThreadDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
