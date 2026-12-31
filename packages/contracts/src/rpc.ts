import {
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
  OrchestrationSearchThreadsError,
} from "./threadSearch.ts";
import {
  LinkedTaskOutputInput,
  LinkedTaskOutputEvent,
  TaskRelationship,
  DelegatedTaskSnapshot,
  ThreadWorkspaceStatus,
  OrchestrationV2RunHistory,
  OrchestrationV2RunHistoryInput,
  OrchestrationGetRunHistoryError,
} from "./orchestrationV2.ts";
import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";

import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  ClientOrchestrationCommand,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetSnapshotError,
  OrchestrationGetTurnDiffError,
  OrchestrationGetTurnDiffInput,
  OrchestrationRpcSchemas,
  OrchestrationGetWorkflowScriptError,
} from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestBusyError,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestInvalidateInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestReviewerCandidateList,
  PullRequestReviewerRequestInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  AUTOMATION_WS_METHODS,
  AutomationRequestError,
  AutomationRpcSchemas,
} from "./automation.ts";
import {
  INTEGRATION_WS_METHODS,
  IntegrationRequestError,
  IntegrationRpcSchemas,
} from "./integrations.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalAttachInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalEvent,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewNavigateInput,
  PreviewOpenInput,
  PreviewRefreshInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  PreviewAutomationError,
  PreviewAutomationHost,
  PreviewAutomationHostFocus,
  PreviewAutomationResponse,
  PreviewAutomationStreamEvent,
} from "./previewAutomation.ts";
import {
  ServerConfigWireEvent,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerSelfUpdateError,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import { UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import { ProviderUsageLimitsSnapshot } from "./providerUsageLimits.ts";
import { AgentMcpServers } from "./agentTools.ts";
import { ServerSettings, ServerSettingsError, ServerSettingsPatch } from "./settings.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
} from "./sourceControl.ts";
import { VcsError } from "./vcs.ts";

export const WS_METHODS = {
  // Project registry methods
  projectsEnsureScratch: "projects.ensureScratch",
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsListEntries: "projects.listEntries",
  projectsReadFile: "projects.readFile",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  filesystemBrowse: "filesystem.browse",
  assetsCreateUrl: "assets.createUrl",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  // Review methods
  reviewGetDiffPreview: "review.getDiffPreview",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",

  // Preview methods
  previewOpen: "preview.open",
  previewNavigate: "preview.navigate",
  previewResize: "preview.resize",
  previewRefresh: "preview.refresh",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewReportStatus: "preview.reportStatus",
  previewAutomationConnect: "previewAutomation.connect",
  previewAutomationRespond: "previewAutomation.respond",
  previewAutomationFocusHost: "previewAutomation.focusHost",

  // Server meta
  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverGetSettings: "server.getSettings",
  toolsAgentMcpServers: "tools.agentMcpServers",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetUsageSummary: "server.getUsageSummary",
  serverSignalProcess: "server.signalProcess",

  // Cloud environment methods
  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  // Pull request methods
  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",

  // Source control methods
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",

  // Streaming subscriptions
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeProviderUsageLimits: "subscribeProviderUsageLimits",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
} as const;

export const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

export const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

export const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

export const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
  }),
  success: ServerProviderUpdatedPayload,
  error: EnvironmentAuthorizationError,
});

export const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

export const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

export const WsServerUpdateServerWithProgressRpc = Rpc.make(
  WS_METHODS.serverUpdateServerWithProgress,
  {
    payload: ServerSelfUpdateInput,
    success: ServerSelfUpdateProgressEvent,
    error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsToolsAgentMcpServersRpc = Rpc.make(WS_METHODS.toolsAgentMcpServers, {
  payload: Schema.Struct({}),
  success: AgentMcpServers,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({ patch: ServerSettingsPatch }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

export const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

export const WsServerGetProcessResourceHistoryRpc = Rpc.make(
  WS_METHODS.serverGetProcessResourceHistory,
  {
    payload: ServerProcessResourceHistoryInput,
    success: ServerProcessResourceHistoryResult,
    error: EnvironmentAuthorizationError,
  },
);

export const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

export const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

export const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

export const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  PullRequestBusyError,
  EnvironmentAuthorizationError,
]);

export const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

export const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

export const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

export const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

export const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

export const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsSetThreadResolutionRpc = Rpc.make(
  WS_METHODS.pullRequestsSetThreadResolution,
  {
    payload: PullRequestThreadResolutionInput,
    success: Schema.Void,
    error: PullRequestRpcError,
  },
);

export const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});
export const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsPullRequestsReviewerCandidatesRpc = Rpc.make(
  WS_METHODS.pullRequestsReviewerCandidates,
  {
    payload: PullRequestRef,
    success: PullRequestReviewerCandidateList,
    error: PullRequestRpcError,
  },
);

export const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

export const WsSourceControlLookupRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlLookupRepository,
  {
    payload: SourceControlRepositoryLookupInput,
    success: SourceControlRepositoryInfo,
    error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
  },
);

export const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

export const WsSourceControlPublishRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlPublishRepository,
  {
    payload: SourceControlPublishRepositoryInput,
    success: SourceControlPublishRepositoryResult,
    error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
  },
);

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

export const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

export const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ projectId: ProjectId }),
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

export const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

export const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

export const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

export const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

export const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

export const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

export const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

export const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

export const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

/**
 * Ephemeral live diff preview for compact/mobile surfaces.
 * Not the persisted Not Codex Review model. Future review sessions should use
 * review.open* + review.getSnapshot.
 */
export const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

export const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

export const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewNavigateRpc = Rpc.make(WS_METHODS.previewNavigate, {
  payload: PreviewNavigateInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewRefreshRpc = Rpc.make(WS_METHODS.previewRefresh, {
  payload: PreviewRefreshInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

export const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

export const WsPreviewAutomationConnectRpc = Rpc.make(WS_METHODS.previewAutomationConnect, {
  payload: PreviewAutomationHost,
  success: PreviewAutomationStreamEvent,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsPreviewAutomationRespondRpc = Rpc.make(WS_METHODS.previewAutomationRespond, {
  payload: PreviewAutomationResponse,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
});

export const WsPreviewAutomationFocusHostRpc = Rpc.make(WS_METHODS.previewAutomationFocusHost, {
  payload: PreviewAutomationHostFocus,
  error: EnvironmentAuthorizationError,
});

export const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(
  WS_METHODS.subscribeDiscoveredLocalServers,
  {
    payload: Schema.Struct({}),
    success: DiscoveredLocalServerList,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

export const WsOrchestrationDispatchCommandRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.dispatchCommand,
  {
    payload: ClientOrchestrationCommand,
    success: OrchestrationRpcSchemas.dispatchCommand.output,
    error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationGetWorkspaceStatusRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getWorkspaceStatus,
  {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(ThreadWorkspaceStatus),
    error: EnvironmentAuthorizationError,
  },
);

export const WsOrchestrationSearchThreadsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.searchThreads, {
  payload: OrchestrationSearchThreadsInput,
  success: OrchestrationSearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});
export const WsOrchestrationGetRunHistoryRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getRunHistory, {
  payload: OrchestrationV2RunHistoryInput,
  success: OrchestrationV2RunHistory,
  error: Schema.Union([OrchestrationGetRunHistoryError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationSubscribeTaskRelationshipsRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeTaskRelationships,
  {
    payload: Schema.Struct({}),
    success: Schema.Array(TaskRelationship),
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationSubscribeLinkedTaskOutputRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput,
  {
    payload: LinkedTaskOutputInput,
    success: LinkedTaskOutputEvent,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationSubscribeDelegatedTasksRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks,
  {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: DelegatedTaskSnapshot,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsOrchestrationStopSubagentRpc = Rpc.make(ORCHESTRATION_WS_METHODS.stopSubagent, {
  payload: OrchestrationRpcSchemas.stopSubagent.input,
  success: OrchestrationRpcSchemas.stopSubagent.output,
  error: EnvironmentAuthorizationError,
});

export const WsOrchestrationGetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationRpcSchemas.getWorkflowScript.input,
    success: OrchestrationRpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationGetTurnDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationGetTurnDiffInput,
  success: OrchestrationRpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

export const WsOrchestrationGetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationGetFullThreadDiffInput,
    success: OrchestrationRpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationGetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationRpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationRpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  },
);

export const WsOrchestrationSubscribeShellRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeShell, {
  payload: OrchestrationRpcSchemas.subscribeShell.input,
  success: OrchestrationRpcSchemas.subscribeShell.output,
  error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsOrchestrationSubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeThread,
  {
    payload: OrchestrationRpcSchemas.subscribeThread.input,
    success: OrchestrationRpcSchemas.subscribeThread.output,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

export const WsAutomationListDefinitionsRpc = Rpc.make(AUTOMATION_WS_METHODS.listDefinitions, {
  payload: AutomationRpcSchemas.listDefinitions.input,
  success: AutomationRpcSchemas.listDefinitions.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationGetDefinitionRpc = Rpc.make(AUTOMATION_WS_METHODS.getDefinition, {
  payload: AutomationRpcSchemas.getDefinition.input,
  success: AutomationRpcSchemas.getDefinition.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationCreateDefinitionRpc = Rpc.make(AUTOMATION_WS_METHODS.createDefinition, {
  payload: AutomationRpcSchemas.createDefinition.input,
  success: AutomationRpcSchemas.createDefinition.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationUpdateDefinitionRpc = Rpc.make(AUTOMATION_WS_METHODS.updateDefinition, {
  payload: AutomationRpcSchemas.updateDefinition.input,
  success: AutomationRpcSchemas.updateDefinition.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationDeleteDefinitionRpc = Rpc.make(AUTOMATION_WS_METHODS.deleteDefinition, {
  payload: AutomationRpcSchemas.deleteDefinition.input,
  success: AutomationRpcSchemas.deleteDefinition.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationRunNowRpc = Rpc.make(AUTOMATION_WS_METHODS.runNow, {
  payload: AutomationRpcSchemas.runNow.input,
  success: AutomationRpcSchemas.runNow.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationCancelRunRpc = Rpc.make(AUTOMATION_WS_METHODS.cancelRun, {
  payload: AutomationRpcSchemas.cancelRun.input,
  success: AutomationRpcSchemas.cancelRun.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationRetryRunRpc = Rpc.make(AUTOMATION_WS_METHODS.retryRun, {
  payload: AutomationRpcSchemas.retryRun.input,
  success: AutomationRpcSchemas.retryRun.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationListRunsRpc = Rpc.make(AUTOMATION_WS_METHODS.listRuns, {
  payload: AutomationRpcSchemas.listRuns.input,
  success: AutomationRpcSchemas.listRuns.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationGetRunRpc = Rpc.make(AUTOMATION_WS_METHODS.getRun, {
  payload: AutomationRpcSchemas.getRun.input,
  success: AutomationRpcSchemas.getRun.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});
export const WsAutomationSubscribeRpc = Rpc.make(AUTOMATION_WS_METHODS.subscribe, {
  payload: AutomationRpcSchemas.subscribe.input,
  success: AutomationRpcSchemas.subscribe.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
  stream: true,
});
export const WsAutomationListTemplatesRpc = Rpc.make(AUTOMATION_WS_METHODS.listTemplates, {
  payload: AutomationRpcSchemas.listTemplates.input,
  success: AutomationRpcSchemas.listTemplates.output,
  error: Schema.Union([AutomationRequestError, EnvironmentAuthorizationError]),
});

export const WsIntegrationListRpc = Rpc.make(INTEGRATION_WS_METHODS.list, {
  payload: IntegrationRpcSchemas.list.input,
  success: IntegrationRpcSchemas.list.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationConfigureLoopAnyRpc = Rpc.make(INTEGRATION_WS_METHODS.configureLoopAny, {
  payload: IntegrationRpcSchemas.configureLoopAny.input,
  success: IntegrationRpcSchemas.configureLoopAny.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationTestLoopAnyRpc = Rpc.make(INTEGRATION_WS_METHODS.testLoopAny, {
  payload: IntegrationRpcSchemas.testLoopAny.input,
  success: IntegrationRpcSchemas.testLoopAny.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationConfigureOpenKrittRpc = Rpc.make(
  INTEGRATION_WS_METHODS.configureOpenKritt,
  {
    payload: IntegrationRpcSchemas.configureOpenKritt.input,
    success: IntegrationRpcSchemas.configureOpenKritt.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationTestOpenKrittRpc = Rpc.make(INTEGRATION_WS_METHODS.testOpenKritt, {
  payload: IntegrationRpcSchemas.testOpenKritt.input,
  success: IntegrationRpcSchemas.testOpenKritt.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationRefreshOpenKrittCatalogRpc = Rpc.make(
  INTEGRATION_WS_METHODS.refreshOpenKrittCatalog,
  {
    payload: IntegrationRpcSchemas.refreshOpenKrittCatalog.input,
    success: IntegrationRpcSchemas.refreshOpenKrittCatalog.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationLaunchOpenKrittScanRpc = Rpc.make(
  INTEGRATION_WS_METHODS.launchOpenKrittScan,
  {
    payload: IntegrationRpcSchemas.launchOpenKrittScan.input,
    success: IntegrationRpcSchemas.launchOpenKrittScan.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationPauseOpenKrittScanRpc = Rpc.make(
  INTEGRATION_WS_METHODS.pauseOpenKrittScan,
  {
    payload: IntegrationRpcSchemas.pauseOpenKrittScan.input,
    success: IntegrationRpcSchemas.pauseOpenKrittScan.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationStopOpenKrittScanRpc = Rpc.make(
  INTEGRATION_WS_METHODS.stopOpenKrittScan,
  {
    payload: IntegrationRpcSchemas.stopOpenKrittScan.input,
    success: IntegrationRpcSchemas.stopOpenKrittScan.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationResumeOpenKrittScanRpc = Rpc.make(
  INTEGRATION_WS_METHODS.resumeOpenKrittScan,
  {
    payload: IntegrationRpcSchemas.resumeOpenKrittScan.input,
    success: IntegrationRpcSchemas.resumeOpenKrittScan.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationListOpenKrittRunsRpc = Rpc.make(
  INTEGRATION_WS_METHODS.listOpenKrittRuns,
  {
    payload: IntegrationRpcSchemas.listOpenKrittRuns.input,
    success: IntegrationRpcSchemas.listOpenKrittRuns.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationListOpenKrittFindingsRpc = Rpc.make(
  INTEGRATION_WS_METHODS.listOpenKrittFindings,
  {
    payload: IntegrationRpcSchemas.listOpenKrittFindings.input,
    success: IntegrationRpcSchemas.listOpenKrittFindings.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationGetOpenKrittFindingRpc = Rpc.make(
  INTEGRATION_WS_METHODS.getOpenKrittFinding,
  {
    payload: IntegrationRpcSchemas.getOpenKrittFinding.input,
    success: IntegrationRpcSchemas.getOpenKrittFinding.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationLaunchOpenKrittRemediationRpc = Rpc.make(
  INTEGRATION_WS_METHODS.launchOpenKrittRemediation,
  {
    payload: IntegrationRpcSchemas.launchOpenKrittRemediation.input,
    success: IntegrationRpcSchemas.launchOpenKrittRemediation.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationRescanOpenKrittRpc = Rpc.make(INTEGRATION_WS_METHODS.rescanOpenKritt, {
  payload: IntegrationRpcSchemas.rescanOpenKritt.input,
  success: IntegrationRpcSchemas.rescanOpenKritt.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationCompareOpenKrittScansRpc = Rpc.make(
  INTEGRATION_WS_METHODS.compareOpenKrittScans,
  {
    payload: IntegrationRpcSchemas.compareOpenKrittScans.input,
    success: IntegrationRpcSchemas.compareOpenKrittScans.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationPreviewOpenKrittSnapshotRpc = Rpc.make(
  INTEGRATION_WS_METHODS.previewOpenKrittSnapshot,
  {
    payload: IntegrationRpcSchemas.previewOpenKrittSnapshot.input,
    success: IntegrationRpcSchemas.previewOpenKrittSnapshot.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationCreateOpenKrittSnapshotRpc = Rpc.make(
  INTEGRATION_WS_METHODS.createOpenKrittSnapshot,
  {
    payload: IntegrationRpcSchemas.createOpenKrittSnapshot.input,
    success: IntegrationRpcSchemas.createOpenKrittSnapshot.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationGetMonkeyLoopyAuthoringContextRpc = Rpc.make(
  INTEGRATION_WS_METHODS.getMonkeyLoopyAuthoringContext,
  {
    payload: IntegrationRpcSchemas.getMonkeyLoopyAuthoringContext.input,
    success: IntegrationRpcSchemas.getMonkeyLoopyAuthoringContext.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationScaffoldMonkeyLoopyRpc = Rpc.make(
  INTEGRATION_WS_METHODS.scaffoldMonkeyLoopy,
  {
    payload: IntegrationRpcSchemas.scaffoldMonkeyLoopy.input,
    success: IntegrationRpcSchemas.scaffoldMonkeyLoopy.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationInferMonkeyLoopyRpc = Rpc.make(INTEGRATION_WS_METHODS.inferMonkeyLoopy, {
  payload: IntegrationRpcSchemas.inferMonkeyLoopy.input,
  success: IntegrationRpcSchemas.inferMonkeyLoopy.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationValidateMonkeyLoopyRpc = Rpc.make(
  INTEGRATION_WS_METHODS.validateMonkeyLoopy,
  {
    payload: IntegrationRpcSchemas.validateMonkeyLoopy.input,
    success: IntegrationRpcSchemas.validateMonkeyLoopy.output,
    error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
  },
);
export const WsIntegrationRunMonkeyLoopyRpc = Rpc.make(INTEGRATION_WS_METHODS.runMonkeyLoopy, {
  payload: IntegrationRpcSchemas.runMonkeyLoopy.input,
  success: IntegrationRpcSchemas.runMonkeyLoopy.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationListRunsRpc = Rpc.make(INTEGRATION_WS_METHODS.listRuns, {
  payload: IntegrationRpcSchemas.listRuns.input,
  success: IntegrationRpcSchemas.listRuns.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationGetRunRpc = Rpc.make(INTEGRATION_WS_METHODS.getRun, {
  payload: IntegrationRpcSchemas.getRun.input,
  success: IntegrationRpcSchemas.getRun.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationInspectRunRpc = Rpc.make(INTEGRATION_WS_METHODS.inspectRun, {
  payload: IntegrationRpcSchemas.inspectRun.input,
  success: IntegrationRpcSchemas.inspectRun.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationCancelRunRpc = Rpc.make(INTEGRATION_WS_METHODS.cancelRun, {
  payload: IntegrationRpcSchemas.cancelRun.input,
  success: IntegrationRpcSchemas.cancelRun.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationResumeRunRpc = Rpc.make(INTEGRATION_WS_METHODS.resumeRun, {
  payload: IntegrationRpcSchemas.resumeRun.input,
  success: IntegrationRpcSchemas.resumeRun.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});
export const WsIntegrationRetryRunRpc = Rpc.make(INTEGRATION_WS_METHODS.retryRun, {
  payload: IntegrationRpcSchemas.retryRun.input,
  success: IntegrationRpcSchemas.retryRun.output,
  error: Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]),
});

export const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    knownConfigDigest: Schema.optionalKey(Schema.String),
    providerStatusDeltas: Schema.optionalKey(Schema.Boolean),
    checkStampDeltas: Schema.optionalKey(Schema.Boolean),
  }),
  success: ServerConfigWireEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

/** Only for servers that advertise `providerUsageLimits`. */
export const WsSubscribeProviderUsageLimitsRpc = Rpc.make(WS_METHODS.subscribeProviderUsageLimits, {
  payload: Schema.Struct({}),
  success: ProviderUsageLimitsSnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WsRpcGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpdateProviderRpc,
  WsServerUpdateServerRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerGetSettingsRpc,
  WsToolsAgentMcpServersRpc,
  WsServerUpdateSettingsRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetUsageSummaryRpc,
  WsServerSignalProcessRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsProjectsListEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsWriteFileRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsAssetsCreateUrlRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsSubscribeVcsStatusRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetDiffPreviewRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewNavigateRpc,
  WsPreviewResizeRpc,
  WsPreviewRefreshRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewReportStatusRpc,
  WsPreviewAutomationConnectRpc,
  WsPreviewAutomationRespondRpc,
  WsPreviewAutomationFocusHostRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeProviderUsageLimitsRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetWorkspaceStatusRpc,
  WsOrchestrationSearchThreadsRpc,
  WsOrchestrationGetRunHistoryRpc,
  WsOrchestrationSubscribeTaskRelationshipsRpc,
  WsOrchestrationSubscribeLinkedTaskOutputRpc,
  WsOrchestrationSubscribeDelegatedTasksRpc,
  WsOrchestrationStopSubagentRpc,
  WsOrchestrationGetWorkflowScriptRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationGetArchivedShellSnapshotRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
  WsAutomationListDefinitionsRpc,
  WsAutomationGetDefinitionRpc,
  WsAutomationCreateDefinitionRpc,
  WsAutomationUpdateDefinitionRpc,
  WsAutomationDeleteDefinitionRpc,
  WsAutomationRunNowRpc,
  WsAutomationCancelRunRpc,
  WsAutomationRetryRunRpc,
  WsAutomationListRunsRpc,
  WsAutomationGetRunRpc,
  WsAutomationSubscribeRpc,
  WsAutomationListTemplatesRpc,
  WsIntegrationListRpc,
  WsIntegrationConfigureLoopAnyRpc,
  WsIntegrationTestLoopAnyRpc,
  WsIntegrationConfigureOpenKrittRpc,
  WsIntegrationTestOpenKrittRpc,
  WsIntegrationRefreshOpenKrittCatalogRpc,
  WsIntegrationLaunchOpenKrittScanRpc,
  WsIntegrationPauseOpenKrittScanRpc,
  WsIntegrationStopOpenKrittScanRpc,
  WsIntegrationResumeOpenKrittScanRpc,
  WsIntegrationListOpenKrittRunsRpc,
  WsIntegrationListOpenKrittFindingsRpc,
  WsIntegrationGetOpenKrittFindingRpc,
  WsIntegrationLaunchOpenKrittRemediationRpc,
  WsIntegrationRescanOpenKrittRpc,
  WsIntegrationCompareOpenKrittScansRpc,
  WsIntegrationPreviewOpenKrittSnapshotRpc,
  WsIntegrationCreateOpenKrittSnapshotRpc,
  WsIntegrationGetMonkeyLoopyAuthoringContextRpc,
  WsIntegrationScaffoldMonkeyLoopyRpc,
  WsIntegrationInferMonkeyLoopyRpc,
  WsIntegrationValidateMonkeyLoopyRpc,
  WsIntegrationRunMonkeyLoopyRpc,
  WsIntegrationListRunsRpc,
  WsIntegrationGetRunRpc,
  WsIntegrationInspectRunRpc,
  WsIntegrationCancelRunRpc,
  WsIntegrationResumeRunRpc,
  WsIntegrationRetryRunRpc,
);
