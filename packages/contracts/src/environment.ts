import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ExecutionEnvironmentPlatformOs = Schema.Literals([
  "darwin",
  "linux",
  "windows",
  "unknown",
]);
export type ExecutionEnvironmentPlatformOs = typeof ExecutionEnvironmentPlatformOs.Type;

export const ExecutionEnvironmentPlatformArch = Schema.Literals(["arm64", "x64", "other"]);
export type ExecutionEnvironmentPlatformArch = typeof ExecutionEnvironmentPlatformArch.Type;

export const ExecutionEnvironmentPlatform = Schema.Struct({
  os: ExecutionEnvironmentPlatformOs,
  arch: ExecutionEnvironmentPlatformArch,
});
export type ExecutionEnvironmentPlatform = typeof ExecutionEnvironmentPlatform.Type;

/** How a server can replace itself with another version when requested remotely. */
export const ServerSelfUpdateMethod = Schema.Literals(["boot-service", "respawn"]);
export type ServerSelfUpdateMethod = typeof ServerSelfUpdateMethod.Type;

/** Update path a client should offer for this server. */
export const ServerSelfUpdateCapability = Schema.Literals([
  "boot-service",
  "respawn",
  "desktop-managed",
]);
export type ServerSelfUpdateCapability = typeof ServerSelfUpdateCapability.Type;

/** Where a new thread starts: the current checkout or a fresh git worktree. */
export const ThreadEnvMode = Schema.Literals(["local", "worktree"]);
export type ThreadEnvMode = typeof ThreadEnvMode.Type;

export const ExecutionEnvironmentCapabilities = Schema.Struct({
  repositoryIdentity: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  connectionProbe: Schema.optionalKey(Schema.Boolean),
  /** Missing on older servers, which still accept inline image attachments. */
  attachmentUploads: Schema.optionalKey(Schema.Boolean),
  /** Missing on servers that only accept image attachments. */
  fileAttachments: Schema.optionalKey(
    Schema.Struct({
      maxUploadBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    }),
  ),
  /** Server understands thread.settle / thread.unsettle commands. Absent on
      pre-settlement servers, so clients treat missing as unsupported and
      never send the commands under version skew. */
  threadSettlement: Schema.optionalKey(Schema.Boolean),
  threadAutoSettlement: Schema.optionalKey(Schema.Boolean),
  linkedTaskOutput: Schema.optionalKey(Schema.Boolean),
  linkedEnvironments: Schema.optionalKey(Schema.Boolean),
  threadSearch: Schema.optionalKey(Schema.Boolean),
  taskRelationships: Schema.optionalKey(Schema.Boolean),
  delegatedTasks: Schema.optionalKey(Schema.Boolean),
  /** Accepts user message.dispatch with start_immediately and stored attachments. */
  messageDispatch: Schema.optionalKey(Schema.Boolean),
  /** Can bind follow-ups to a live Claude attempt without starting a run. */
  claudeActiveSteering: Schema.optionalKey(Schema.Boolean),
  /** Accepts a model selection on the same Claude instance during a live turn. */
  claudeSteerModelSelection: Schema.optionalKey(Schema.Boolean),
  codexActiveSteering: Schema.optionalKey(Schema.Boolean),
  restartActiveRun: Schema.optionalKey(Schema.Boolean),
  restartWithProvider: Schema.optionalKey(Schema.Boolean),
  runInterrupt: Schema.optionalKey(Schema.Boolean),
  /** Explicit provider handoffs and changes to the current instance's model. */
  providerSwitch: Schema.optionalKey(Schema.Boolean),
  scratchProjects: Schema.optionalKey(Schema.Boolean),
  threadWorkspaceRecovery: Schema.optionalKey(Schema.Boolean),
  projectWorkspaceRepair: Schema.optionalKey(Schema.Boolean),
  freshContext: Schema.optionalKey(Schema.Boolean),
  threadMergeBack: Schema.optionalKey(Schema.Boolean),
  threadFork: Schema.optionalKey(Schema.Boolean),
  sideChats: Schema.optionalKey(Schema.Boolean),
  discardUnusedSideChats: Schema.optionalKey(Schema.Boolean),
  threadWorkspaceMove: Schema.optionalKey(Schema.Boolean),
  threadModelSelection: Schema.optionalKey(Schema.Boolean),
  /** Server can delay message.dispatch until the active turn finishes. */
  queueAfterActive: Schema.optionalKey(Schema.Boolean),
  compactBeforeSend: Schema.optionalKey(Schema.Boolean),
  /** Accepts inline images on waiting messages from the mobile outbox. */
  queuedImages: Schema.optionalKey(Schema.Boolean),
  queuedRunModelEdit: Schema.optionalKey(Schema.Boolean),
  queuedRunAttachmentEdit: Schema.optionalKey(Schema.Boolean),
  queuedRunEdit: Schema.optionalKey(Schema.Boolean),
  deferredExistingWorktreeLaunch: Schema.optionalKey(Schema.Boolean),
  deferredRootLaunch: Schema.optionalKey(Schema.Boolean),
  deferredWorktreeLaunch: Schema.optionalKey(Schema.Boolean),
  resumeInterruptedCodex: Schema.optionalKey(Schema.Boolean),
  resumeInterruptedClaude: Schema.optionalKey(Schema.Boolean),
  resumeInterruptedOpenCode: Schema.optionalKey(Schema.Boolean),
  resumeUnsentRun: Schema.optionalKey(Schema.Boolean),
  preparedRunRetry: Schema.optionalKey(Schema.Boolean),
  queueHold: Schema.optionalKey(Schema.Boolean),
  promoteQueuedMessage: Schema.optionalKey(Schema.Boolean),
  queuedRunReorder: Schema.optionalKey(Schema.Boolean),
  queuedRunCancel: Schema.optionalKey(Schema.Boolean),
  /** Server understands thread.snooze / thread.unsnooze commands. Same
      version-skew contract as threadSettlement. */
  threadSnooze: Schema.optionalKey(Schema.Boolean),
  /** Server understands thread.pin / thread.unpin commands. */
  threadPinning: Schema.optionalKey(Schema.Boolean),
  /** Server understands persistent pinned-thread ordering. */
  threadPinReorder: Schema.optionalKey(Schema.Boolean),
  /** Server exposes the bounded, multi-provider pull-request read APIs. */
  pullRequests: Schema.optionalKey(Schema.Boolean),
  /** Server understands regenerateTitle on thread.meta.update. Absent on
      older servers, so clients hide the action instead of sending it. */
  threadTitleRegeneration: Schema.optionalKey(Schema.Boolean),
  /** Server persists a pull request reference on thread.meta.update. */
  threadPullRequestLinking: Schema.optionalKey(Schema.Boolean),
  /** Server streams the latest usage limits of each provider instance. */
  providerUsageLimits: Schema.optionalKey(Schema.Boolean),
  /** Absent on servers that must be relaunched manually. */
  serverSelfUpdate: Schema.optionalKey(ServerSelfUpdateCapability),
  /** Server can stream update progress before the connection restarts. */
  serverSelfUpdateProgress: Schema.optionalKey(Schema.Boolean),
  /** Agent-activity publishes (push notifications and Live Activities)
      currently leave this environment: the publish opt-in is enabled and the
      relay link credentials exist. Clients skip seeding a Live Activity when
      this is false — no update would ever repaint it. Absent on older
      servers, which may still publish, so only an explicit false skips. */
  agentActivityPublishing: Schema.optionalKey(Schema.Boolean),
});
export type ExecutionEnvironmentCapabilities = typeof ExecutionEnvironmentCapabilities.Type;

export const ExecutionEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  platform: ExecutionEnvironmentPlatform,
  serverVersion: TrimmedNonEmptyString,
  /** Highest applied migration. Older servers omit this and require a fresh shell. */
  databaseMigration: Schema.optionalKey(Schema.Int),
  capabilities: ExecutionEnvironmentCapabilities,
});
export type ExecutionEnvironmentDescriptor = typeof ExecutionEnvironmentDescriptor.Type;

export const EnvironmentConnectionState = Schema.Literals([
  "connecting",
  "connected",
  "disconnected",
  "error",
]);
export type EnvironmentConnectionState = typeof EnvironmentConnectionState.Type;

export const RepositoryIdentityLocator = Schema.Struct({
  source: Schema.Literal("git-remote"),
  remoteName: TrimmedNonEmptyString,
  remoteUrl: TrimmedNonEmptyString,
});
export type RepositoryIdentityLocator = typeof RepositoryIdentityLocator.Type;

export const RepositoryIdentity = Schema.Struct({
  canonicalKey: TrimmedNonEmptyString,
  locator: RepositoryIdentityLocator,
  rootPath: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
  provider: Schema.optionalKey(TrimmedNonEmptyString),
  owner: Schema.optionalKey(TrimmedNonEmptyString),
  name: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RepositoryIdentity = typeof RepositoryIdentity.Type;

export const ScopedProjectRef = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type ScopedProjectRef = typeof ScopedProjectRef.Type;

export const ScopedThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadRef = typeof ScopedThreadRef.Type;

export const ScopedThreadSessionRef = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadSessionRef = typeof ScopedThreadSessionRef.Type;
