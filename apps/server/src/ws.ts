import { PeerLinks } from "./peer/PeerLinks.ts";
import { makeManagedProjectFolders } from "./project/ManagedProjectFolders.ts";
import * as FileSystem from "effect/FileSystem";
import {
  providerStatusUpdate,
  serverConfigSnapshotDigest,
  serverConfigSnapshotUnchangedEvent,
} from "@notcodex/shared/serverConfig";
import { workspaceDirectoryStatus } from "./orchestration-v2/WorkspaceActivity.ts";
import {
  canReplay,
  logIdentity,
  synchronizedStream,
  withEventLogDescriptor,
} from "./orchestration-v2/EventLog.ts";
import { withLiveTextDeltas } from "./orchestration-v2/ThreadStream.ts";
import {
  projectIdentitiesDigest,
  shellStreamForSubscriber,
  shellWireMarkers,
} from "./orchestration-v2/ShellStream.ts";
import { clientCommandOptions } from "./orchestration/ClientOrigin.ts";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL,
  AUTOMATION_WS_METHODS,
  INTEGRATION_WS_METHODS,
  AutomationRequestError,
  IntegrationRequestError,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthReviewWriteScope,
  AuthRelayWriteScope,
  AuthTerminalOperateScope,
  AuthAccessReadScope,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  type AuthEnvironmentScope,
  AuthSessionId,
  CommandId,
  type DiscoveredLocalServerList,
  type EditorId,
  type FileManagerRevealKind,
  type OrchestrationCommand,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  OrchestrationDispatchCommandError,
  type OrchestrationEvent,
  type OrchestrationThreadStreamItem,
  type OrchestrationShellStreamEvent,
  OrchestrationGetFullThreadDiffError,
  OrchestrationSearchThreadsError,
  OrchestrationGetRunHistoryError,
  OrchestrationGetSnapshotError,
  OrchestrationGetTurnDiffError,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  type ServerSelfUpdateError,
  type ServerSelfUpdateProgressEvent,
  type FilesystemBrowseFailure,
  FilesystemBrowseError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  EnvironmentAuthorizationError,
  ThreadId,
  type TerminalAttachStreamEvent,
  type TerminalError,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  WS_METHODS,
  WsRpcGroup,
} from "@notcodex/contracts";
import { HttpRouter, HttpServerRequest, HttpServerRespondable } from "effect/unstable/http";
import { RpcSerialization, RpcServer } from "effect/unstable/rpc";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as ServerConfig from "./config.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import {
  liveToolUpdateKey,
  projectActivityEvent,
  projectThreadDetailSnapshot,
} from "./orchestration/ActivityPayloadProjection.ts";
import {
  dispatchWithAttachmentCleanup,
  normalizeDispatchCommand,
  normalizeOrReplayDispatch,
} from "./orchestration/Normalizer.ts";
import * as OrchestrationEngine from "./orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { ThreadDeletionReactor } from "./orchestration/Services/ThreadDeletionReactor.ts";
import {
  observeRpcEffect as instrumentRpcEffect,
  observeRpcStream as instrumentRpcStream,
  observeRpcStreamEffect as instrumentRpcStreamEffect,
} from "./observability/RpcInstrumentation.ts";
import { ProviderService } from "./provider/Services/ProviderService.ts";
import { subscribeTaskRelationships } from "./orchestration-v2/TaskRelationships.ts";
import {
  subscribeDelegatedTasks,
  stopDelegatedTask,
} from "./orchestration-v2/DelegatedTaskFeed.ts";
import * as ProviderRegistry from "./provider/Services/ProviderRegistry.ts";
import * as ProviderUsageLimits from "./provider/ProviderUsageLimits.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as Path from "effect/Path";
import { listAgentMcpServers } from "./mcp/AgentMcpServers.ts";
import { deriveProviderInstanceConfigMap } from "./provider/Layers/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import { readWorkflowScript } from "./orchestration/workflowScriptQuery.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ReviewService from "./review/ReviewService.ts";
import {
  estimateSerializedBytes,
  bufferLiveEvents,
  type LiveStreamBufferError,
} from "./orchestration-v2/LiveStreamBudget.ts";
import { shellChange, type ShellChange } from "./orchestration-v2/ShellChangeLog.ts";
import { makeLaunchWorkspace } from "./orchestration-v2/LaunchWorkspace.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as AzureDevOpsCli from "./sourceControl/AzureDevOpsCli.ts";
import * as BitbucketApi from "./sourceControl/BitbucketApi.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as GitLabCli from "./sourceControl/GitLabCli.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as AutomationService from "./automation/Services/AutomationService.ts";
import * as IntegrationService from "./integrations/Services/IntegrationService.ts";
import { limitIntegrationRunOperationsToScope } from "./integrations/integrationRunOperations.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "./auth/http.ts";
import * as RelayClient from "@notcodex/shared/relayClient";
const isOrchestrationDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);
const isAutomationRequestError = Schema.is(AutomationRequestError);

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const CONFIG_DISCOVERY_TIMEOUT = Duration.seconds(5);

const resolveDiscoveryForConfig = <A, E, R>(
  discovery: Effect.Effect<A, E, R>,
  onTimeout: () => A,
) =>
  discovery.pipe(
    Effect.timeoutOption(CONFIG_DISCOVERY_TIMEOUT),
    Effect.map(Option.getOrElse(onTimeout)),
  );

export const resolveAvailableEditorsForConfig = <A, E, R>(
  discovery: Effect.Effect<ReadonlyArray<A>, E, R>,
) => resolveDiscoveryForConfig(discovery, () => []);

export const resolveFileManagerRevealKindForConfig = <E, R>(
  discovery: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) => resolveDiscoveryForConfig(discovery, () => undefined);

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCanonicalizeFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: "canonicalize",
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return { failure: "read_directory_failed", parentPath: error.parentPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspacePaths.WorkspacePathOutsideRootError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
      };
    case "WorkspaceFilePathEscapeError":
      return {
        failure: "resolved_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

// Keep this filter aligned with getThreadEventWatermarkRow. A watermark
// for an event the client never receives stalls older-page loading.
export function isThreadDetailEvent(event: OrchestrationEvent): event is Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.message-sent"
      | "thread.meta-updated"
      | "thread.turn-start-requested"
      | "thread.turn-interrupt-requested"
      | "thread.session-stop-requested"
      | "thread.archived"
      | "thread.proposed-plan-upserted"
      | "thread.activity-appended"
      | "thread.turn-diff-completed"
      | "thread.reverted"
      | "thread.session-set";
  }
> {
  return (
    event.type === "thread.message-sent" ||
    (event.type === "thread.meta-updated" &&
      (event.payload.workspaceMove !== undefined ||
        event.payload.queueMove !== undefined ||
        event.payload.queueRelease !== undefined ||
        event.payload.modelSelection !== undefined)) ||
    (event.type === "thread.turn-start-requested" &&
      (event.payload.queueAfterActive === true || event.payload.releasedRunId !== undefined)) ||
    (event.type === "thread.turn-interrupt-requested" &&
      (event.payload.turnId === undefined || event.payload.holdQueue === true)) ||
    event.type === "thread.session-stop-requested" ||
    event.type === "thread.archived" ||
    event.type === "thread.proposed-plan-upserted" ||
    event.type === "thread.activity-appended" ||
    event.type === "thread.turn-diff-completed" ||
    event.type === "thread.reverted" ||
    event.type === "thread.session-set"
  );
}

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

const RPC_REQUIRED_SCOPE = new Map<string, AuthEnvironmentScope>([
  [AUTOMATION_WS_METHODS.listDefinitions, AuthOrchestrationReadScope],
  [AUTOMATION_WS_METHODS.getDefinition, AuthOrchestrationReadScope],
  [AUTOMATION_WS_METHODS.createDefinition, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.updateDefinition, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.deleteDefinition, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.runNow, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.cancelRun, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.retryRun, AuthOrchestrationOperateScope],
  [AUTOMATION_WS_METHODS.listRuns, AuthOrchestrationReadScope],
  [AUTOMATION_WS_METHODS.getRun, AuthOrchestrationReadScope],
  [AUTOMATION_WS_METHODS.subscribe, AuthOrchestrationReadScope],
  [AUTOMATION_WS_METHODS.listTemplates, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.list, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.configureLoopAny, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.testLoopAny, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.configureOpenKritt, AuthOrchestrationOperateScope],
  // Both probes issue outbound requests to the operator's private Open Kritt
  // instance, so they require operate scope like `testLoopAny`; read scope must
  // not authorize egress.
  [INTEGRATION_WS_METHODS.testOpenKritt, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.refreshOpenKrittCatalog, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.launchOpenKrittScan, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.pauseOpenKrittScan, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.stopOpenKrittScan, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.resumeOpenKrittScan, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.listOpenKrittRuns, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.listOpenKrittFindings, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.getOpenKrittFinding, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.launchOpenKrittRemediation, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.rescanOpenKritt, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.compareOpenKrittScans, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.previewOpenKrittSnapshot, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.createOpenKrittSnapshot, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.getMonkeyLoopyAuthoringContext, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.scaffoldMonkeyLoopy, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.inferMonkeyLoopy, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.validateMonkeyLoopy, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.runMonkeyLoopy, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.listRuns, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.getRun, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.inspectRun, AuthOrchestrationReadScope],
  [INTEGRATION_WS_METHODS.cancelRun, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.resumeRun, AuthOrchestrationOperateScope],
  [INTEGRATION_WS_METHODS.retryRun, AuthOrchestrationOperateScope],
  [ORCHESTRATION_WS_METHODS.dispatchCommand, AuthOrchestrationOperateScope],
  [ORCHESTRATION_WS_METHODS.getWorkspaceStatus, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.searchThreads, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.getRunHistory, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.subscribeTaskRelationships, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.stopSubagent, AuthOrchestrationOperateScope],
  [ORCHESTRATION_WS_METHODS.getWorkflowScript, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.getTurnDiff, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.getFullThreadDiff, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.subscribeShell, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot, AuthOrchestrationReadScope],
  [ORCHESTRATION_WS_METHODS.subscribeThread, AuthOrchestrationReadScope],
  [WS_METHODS.serverProbe, AuthOrchestrationReadScope],
  [WS_METHODS.serverGetConfig, AuthOrchestrationReadScope],
  [WS_METHODS.serverRefreshProviders, AuthOrchestrationOperateScope],
  [WS_METHODS.serverUpdateProvider, AuthOrchestrationOperateScope],
  [WS_METHODS.serverUpdateServer, AuthOrchestrationOperateScope],
  [WS_METHODS.serverUpdateServerWithProgress, AuthOrchestrationOperateScope],
  [WS_METHODS.serverUpsertKeybinding, AuthOrchestrationOperateScope],
  [WS_METHODS.serverRemoveKeybinding, AuthOrchestrationOperateScope],
  [WS_METHODS.serverGetSettings, AuthOrchestrationReadScope],
  [WS_METHODS.toolsAgentMcpServers, AuthOrchestrationOperateScope],
  [WS_METHODS.serverUpdateSettings, AuthOrchestrationOperateScope],
  [WS_METHODS.serverDiscoverSourceControl, AuthOrchestrationReadScope],
  [WS_METHODS.serverGetTraceDiagnostics, AuthOrchestrationReadScope],
  [WS_METHODS.serverGetProcessDiagnostics, AuthOrchestrationReadScope],
  [WS_METHODS.serverGetProcessResourceHistory, AuthOrchestrationReadScope],
  [WS_METHODS.serverGetUsageSummary, AuthOrchestrationReadScope],
  [WS_METHODS.serverSignalProcess, AuthOrchestrationOperateScope],
  [WS_METHODS.cloudGetRelayClientStatus, AuthRelayWriteScope],
  [WS_METHODS.cloudInstallRelayClient, AuthRelayWriteScope],
  [WS_METHODS.pullRequestsList, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsListStats, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsDetail, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsActivity, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsDiffFileContents, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsRunAction, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsUpdate, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsComment, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsUpdateComment, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsSubmitReview, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsReplyToThread, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsSetThreadResolution, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsSetReaction, AuthOrchestrationOperateScope],
  [WS_METHODS.pullRequestsInvalidate, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsReviewerCandidates, AuthOrchestrationReadScope],
  [WS_METHODS.pullRequestsRequestReviewers, AuthOrchestrationOperateScope],
  [WS_METHODS.sourceControlLookupRepository, AuthOrchestrationReadScope],
  [WS_METHODS.sourceControlCloneRepository, AuthOrchestrationOperateScope],
  [WS_METHODS.sourceControlPublishRepository, AuthOrchestrationOperateScope],
  [WS_METHODS.projectsEnsureScratch, AuthOrchestrationOperateScope],
  [WS_METHODS.projectsListEntries, AuthOrchestrationReadScope],
  [WS_METHODS.projectsReadFile, AuthOrchestrationReadScope],
  [WS_METHODS.projectsSearchEntries, AuthOrchestrationReadScope],
  [WS_METHODS.projectsWriteFile, AuthOrchestrationOperateScope],
  [WS_METHODS.shellOpenInEditor, AuthOrchestrationOperateScope],
  [WS_METHODS.filesystemBrowse, AuthOrchestrationReadScope],
  [WS_METHODS.assetsCreateUrl, AuthOrchestrationReadScope],
  [WS_METHODS.attachmentsCreateUploadUrl, AuthOrchestrationOperateScope],
  [WS_METHODS.attachmentsDelete, AuthOrchestrationOperateScope],
  [WS_METHODS.subscribeVcsStatus, AuthOrchestrationReadScope],
  [WS_METHODS.vcsRefreshStatus, AuthOrchestrationReadScope],
  [WS_METHODS.vcsPull, AuthOrchestrationOperateScope],
  [WS_METHODS.gitRunStackedAction, AuthOrchestrationOperateScope],
  [WS_METHODS.gitResolvePullRequest, AuthOrchestrationOperateScope],
  [WS_METHODS.gitPreparePullRequestThread, AuthOrchestrationOperateScope],
  [WS_METHODS.vcsListRefs, AuthOrchestrationReadScope],
  [WS_METHODS.vcsCreateWorktree, AuthOrchestrationOperateScope],
  [WS_METHODS.vcsRemoveWorktree, AuthOrchestrationOperateScope],
  [WS_METHODS.vcsCreateRef, AuthOrchestrationOperateScope],
  [WS_METHODS.vcsSwitchRef, AuthOrchestrationOperateScope],
  [WS_METHODS.vcsInit, AuthOrchestrationOperateScope],
  [WS_METHODS.reviewGetDiffPreview, AuthReviewWriteScope],
  [WS_METHODS.terminalOpen, AuthTerminalOperateScope],
  [WS_METHODS.terminalAttach, AuthTerminalOperateScope],
  [WS_METHODS.terminalWrite, AuthTerminalOperateScope],
  [WS_METHODS.terminalResize, AuthTerminalOperateScope],
  [WS_METHODS.terminalClear, AuthTerminalOperateScope],
  [WS_METHODS.terminalRestart, AuthTerminalOperateScope],
  [WS_METHODS.terminalClose, AuthTerminalOperateScope],
  [WS_METHODS.subscribeTerminalEvents, AuthTerminalOperateScope],
  [WS_METHODS.subscribeTerminalMetadata, AuthTerminalOperateScope],
  [WS_METHODS.previewOpen, AuthOrchestrationOperateScope],
  [WS_METHODS.previewNavigate, AuthOrchestrationOperateScope],
  [WS_METHODS.previewResize, AuthOrchestrationOperateScope],
  [WS_METHODS.previewRefresh, AuthOrchestrationOperateScope],
  [WS_METHODS.previewClose, AuthOrchestrationOperateScope],
  [WS_METHODS.previewList, AuthOrchestrationReadScope],
  [WS_METHODS.previewReportStatus, AuthOrchestrationOperateScope],
  [WS_METHODS.previewAutomationConnect, AuthOrchestrationOperateScope],
  [WS_METHODS.previewAutomationRespond, AuthOrchestrationOperateScope],
  [WS_METHODS.previewAutomationFocusHost, AuthOrchestrationOperateScope],
  [WS_METHODS.subscribePreviewEvents, AuthOrchestrationReadScope],
  [WS_METHODS.subscribeDiscoveredLocalServers, AuthOrchestrationReadScope],
  [WS_METHODS.subscribeServerConfig, AuthOrchestrationReadScope],
  [WS_METHODS.subscribeProviderUsageLimits, AuthOrchestrationReadScope],
  [WS_METHODS.subscribeServerLifecycle, AuthOrchestrationReadScope],
  [WS_METHODS.subscribeAuthAccess, AuthAccessReadScope],
]);

export function rpcRequiredScopeForMethod(method: string): AuthEnvironmentScope {
  const requiredScope = RPC_REQUIRED_SCOPE.get(method);
  if (requiredScope === undefined) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  return requiredScope;
}

function toAuthAccessStreamEvent(
  change: PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: change.pairingLink,
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

const makeWsRpcLayer = (
  commandOptions: ReturnType<typeof clientCommandOptions>,
  currentSession: EnvironmentAuth.AuthenticatedSession,
  previewAutomationBroker: PreviewAutomationBroker.PreviewAutomationBroker["Service"],
) =>
  WsRpcGroup.toLayer(
    Effect.gen(function* () {
      const peers = yield* PeerLinks;
      const currentSessionId = currentSession.sessionId;
      const crypto = yield* Crypto.Crypto;
      const projectionSnapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
      const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
      const threadDeletionReactor = yield* ThreadDeletionReactor;
      const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
      const keybindings = yield* Keybindings.Keybindings;
      const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
      const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
      const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
      const review = yield* ReviewService.ReviewService;
      const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
      const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const terminalManager = yield* TerminalManager.TerminalManager;
      const previewManager = yield* PreviewManager.PreviewManager;
      const portDiscovery = yield* PortScanner.PortDiscovery;
      const providerService = yield* ProviderService;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      const providerUsageLimits = yield* ProviderUsageLimits.ProviderUsageLimits;
      const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
      const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
      const config = yield* ServerConfig.ServerConfig;
      const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
      const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const managedFolders = yield* makeManagedProjectFolders;
      const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const launchWorkspace = yield* makeLaunchWorkspace;
      const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
      const automaticGitFetchInterval = serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.automaticGitFetchInterval),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to read automatic Git fetch interval setting", {
            detail: cause.message,
          }).pipe(Effect.as(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL)),
        ),
      );
      const sourceControlRepositories =
        yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const pullRequests = yield* PullRequestService.PullRequestService;
      const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
      const sessions = yield* SessionStore.SessionStore;
      const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
      const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
      const usage = yield* UsageService.UsageService;
      const relayClient = yield* RelayClient.RelayClient;
      const automationService = yield* AutomationService.AutomationService;
      const integrationUnavailable = new IntegrationRequestError({
        code: "not-configured",
        message: "Integrations are unavailable in this server runtime.",
      });
      const integrationService = Option.getOrElse(
        yield* Effect.serviceOption(IntegrationService.IntegrationService),
        () =>
          IntegrationService.IntegrationService.of({
            list: Effect.fail(integrationUnavailable),
            configureLoopAny: () => Effect.fail(integrationUnavailable),
            testLoopAny: Effect.fail(integrationUnavailable),
            configureOpenKritt: () => Effect.fail(integrationUnavailable),
            testOpenKritt: Effect.fail(integrationUnavailable),
            refreshOpenKrittCatalog: Effect.fail(integrationUnavailable),
            launchOpenKrittScan: () => Effect.fail(integrationUnavailable),
            pauseOpenKrittScan: () => Effect.fail(integrationUnavailable),
            stopOpenKrittScan: () => Effect.fail(integrationUnavailable),
            resumeOpenKrittScan: () => Effect.fail(integrationUnavailable),
            listOpenKrittRuns: () => Effect.fail(integrationUnavailable),
            listOpenKrittFindings: () => Effect.fail(integrationUnavailable),
            getOpenKrittFinding: () => Effect.fail(integrationUnavailable),
            launchOpenKrittRemediation: () => Effect.fail(integrationUnavailable),
            rescanOpenKritt: () => Effect.fail(integrationUnavailable),
            compareOpenKrittScans: () => Effect.fail(integrationUnavailable),
            previewOpenKrittSnapshot: () => Effect.fail(integrationUnavailable),
            createOpenKrittSnapshot: () => Effect.fail(integrationUnavailable),
            getMonkeyLoopyAuthoringContext: Effect.fail(integrationUnavailable),
            scaffoldMonkeyLoopy: () => Effect.fail(integrationUnavailable),
            inferMonkeyLoopy: () => Effect.fail(integrationUnavailable),
            validateMonkeyLoopy: () => Effect.fail(integrationUnavailable),
            runMonkeyLoopy: () => Effect.fail(integrationUnavailable),
            listRuns: () => Effect.fail(integrationUnavailable),
            getRun: () => Effect.fail(integrationUnavailable),
            inspectRun: () => Effect.fail(integrationUnavailable),
            cancelRun: () => Effect.fail(integrationUnavailable),
            resumeRun: () => Effect.fail(integrationUnavailable),
            retryRun: () => Effect.fail(integrationUnavailable),
          }),
      );
      const authorizationError = (requiredScope: AuthEnvironmentScope) =>
        new EnvironmentAuthorizationError({
          message: `The authenticated token is missing required scope: ${requiredScope}.`,
          requiredScope,
        });
      const authorizeEffect = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? effect
          : Effect.fail(authorizationError(requiredScope));
      const authorizeStream = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        stream: Stream.Stream<A, E, R>,
      ): Stream.Stream<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? stream
          : Stream.fail(authorizationError(requiredScope));
      const observeRpcEffect = <A, E, R>(
        method: string,
        effect: Effect.Effect<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcEffect(
          method,
          authorizeEffect(rpcRequiredScopeForMethod(method), effect),
          traceAttributes,
        );
      const observeRpcStream = <A, E, R>(
        method: string,
        stream: Stream.Stream<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStream(
          method,
          authorizeStream(rpcRequiredScopeForMethod(method), stream),
          traceAttributes,
        );
      const observeRpcStreamEffect = <A, StreamError, StreamContext, EffectError, EffectContext>(
        method: string,
        effect: Effect.Effect<
          Stream.Stream<A, StreamError, StreamContext>,
          EffectError,
          EffectContext
        >,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStreamEffect(
          method,
          authorizeEffect(rpcRequiredScopeForMethod(method), effect),
          traceAttributes,
        );
      const toDispatchCommandError = (cause: unknown, fallbackMessage: string) =>
        isOrchestrationDispatchCommandError(cause)
          ? cause
          : new OrchestrationDispatchCommandError({
              message: cause instanceof Error ? cause.message : fallbackMessage,
              cause,
            });
      const randomUUID = crypto.randomUUIDv4.pipe(
        Effect.mapError((cause) =>
          toDispatchCommandError(cause, "Failed to generate orchestration command identifier."),
        ),
      );
      const serverCommandId = (tag: string) =>
        randomUUID.pipe(Effect.map((uuid) => CommandId.make(`server:${tag}:${uuid}`)));

      const loadAuthAccessSnapshot = () =>
        Effect.all({
          pairingLinks: serverAuth.listPairingLinks(),
          clientSessions: serverAuth.listClientSessions(currentSessionId),
        }).pipe(
          Effect.mapError(
            (error) =>
              new AuthAccessStreamError({
                message: error.message,
              }),
          ),
        );

      const toBootstrapDispatchCommandCauseError = (cause: Cause.Cause<unknown>) => {
        const error = Cause.squash(cause);
        return isOrchestrationDispatchCommandError(error)
          ? error
          : new OrchestrationDispatchCommandError({
              message:
                error instanceof Error ? error.message : "Failed to bootstrap thread turn start.",
              cause,
            });
      };

      const toShellStreamEvent = (
        event: ShellChange,
      ): Effect.Effect<
        Option.Option<OrchestrationShellStreamEvent>,
        OrchestrationGetSnapshotError,
        never
      > => {
        switch (event.type) {
          case "project.created":
          case "project.meta-updated":
            return projectUpsertOrRemove(ProjectId.make(event.aggregateId), event.sequence);
          case "project.deleted":
            return Effect.succeed(
              Option.some({
                kind: "project-removed" as const,
                sequence: event.sequence,
                projectId: ProjectId.make(event.aggregateId),
              }),
            );
          case "thread.deleted":
          case "thread.archived":
            return Effect.succeed(
              Option.some({
                kind: "thread-removed" as const,
                sequence: event.sequence,
                threadId: ThreadId.make(event.aggregateId),
              }),
            );
          case "thread.unarchived":
            return threadUpsertOrRemove(ThreadId.make(event.aggregateId), event.sequence);
          default:
            if (event.aggregateKind !== "thread") {
              return Effect.succeed(Option.none());
            }
            return threadUpsertOrRemove(ThreadId.make(event.aggregateId), event.sequence);
        }
      };

      // Coalescing makes each projection read represent every event for that
      // aggregate in the current window. Retry a typed persistence failure once
      // so a brief read failure cannot strand the shell at its previous state.
      // Fail the subscription if both attempts fail. Advancing a cursor past
      // an unread row would leave the client permanently out of sync.
      const retryShellProjectionRead = <A, E>(
        aggregateKind: "project" | "thread",
        aggregateId: string,
        read: Effect.Effect<A, E>,
      ): Effect.Effect<Option.Option<A>, OrchestrationGetSnapshotError, never> =>
        read.pipe(
          Effect.retry({ times: 1 }),
          Effect.map(Option.some),
          Effect.tapError((error) =>
            Effect.logWarning("orchestration shell projection refetch failed", {
              aggregateKind,
              aggregateId,
              error,
            }),
          ),
          Effect.mapError(
            (cause) =>
              new OrchestrationGetSnapshotError({
                message: "Failed to refresh orchestration shell row",
                cause,
              }),
          ),
        );

      const projectUpsertOrRemove = (
        projectId: ProjectId,
        sequence: number,
      ): Effect.Effect<
        Option.Option<OrchestrationShellStreamEvent>,
        OrchestrationGetSnapshotError,
        never
      > =>
        retryShellProjectionRead(
          "project",
          projectId,
          projectionSnapshotQuery.getProjectShellById(projectId),
        ).pipe(
          Effect.map(
            Option.flatMap((project) =>
              Option.match(project, {
                onNone: () =>
                  Option.some<OrchestrationShellStreamEvent>({
                    kind: "project-removed",
                    sequence,
                    projectId,
                  }),
                onSome: (nextProject) =>
                  Option.some<OrchestrationShellStreamEvent>({
                    kind: "project-upserted",
                    sequence,
                    project: nextProject,
                  }),
              }),
            ),
          ),
        );

      // Refetch a thread's shell and emit an upsert if it is still active, or a
      // removal if the projection has no active row for it. This keeps a
      // coalesced delete/archive burst correct even when its final event would
      // normally be represented by a refetch.
      const threadUpsertOrRemove = (
        threadId: ThreadId,
        sequence: number,
      ): Effect.Effect<
        Option.Option<OrchestrationShellStreamEvent>,
        OrchestrationGetSnapshotError,
        never
      > =>
        retryShellProjectionRead(
          "thread",
          threadId,
          projectionSnapshotQuery.getThreadShellById(threadId),
        ).pipe(
          Effect.map(
            Option.flatMap((thread) =>
              Option.match(thread, {
                onNone: () =>
                  Option.some<OrchestrationShellStreamEvent>({
                    kind: "thread-removed",
                    sequence,
                    threadId,
                  }),
                onSome: (nextThread) =>
                  Option.some<OrchestrationShellStreamEvent>({
                    kind: "thread-upserted",
                    sequence,
                    thread: nextThread,
                  }),
              }),
            ),
          ),
        );

      // Projection reads return current aggregate state, so only the latest
      // event per aggregate in a short window needs a refetch. Re-sort the
      // survivors by sequence before emitting because clients apply them in
      // monotonically increasing order.
      const SHELL_REFETCH_CONCURRENCY = 8;
      const coalesceShellEvents = (
        events: ReadonlyArray<ShellChange>,
      ): Effect.Effect<
        ReadonlyArray<OrchestrationShellStreamEvent>,
        OrchestrationGetSnapshotError,
        never
      > =>
        Effect.gen(function* () {
          if (events.length === 0) return [];

          const latestByAggregate = new Map<string, ShellChange>();
          for (const event of events) {
            latestByAggregate.set(`${event.aggregateKind}:${event.aggregateId}`, event);
          }
          const survivors = Array.from(latestByAggregate.values()).sort(
            (left, right) => left.sequence - right.sequence,
          );
          const shellEvents = yield* Effect.forEach(survivors, toShellStreamEvent, {
            concurrency: SHELL_REFETCH_CONCURRENCY,
          });
          return shellEvents.flatMap((option) => (Option.isSome(option) ? [option.value] : []));
        });

      const SHELL_COALESCE_WINDOW = Duration.millis(50);
      const SHELL_COALESCE_MAX_CHUNK = 512;
      // Existing clients resume both subscriptions on a typed snapshot error.
      const resumeAfterOverflow = (cause: LiveStreamBufferError) =>
        new OrchestrationGetSnapshotError({ message: cause.message, cause });

      const coalesceShellStream = <E, R>(
        stream: Stream.Stream<ShellChange, E, R>,
      ): Stream.Stream<OrchestrationShellStreamEvent, E | OrchestrationGetSnapshotError, R> =>
        stream.pipe(
          Stream.groupedWithin(SHELL_COALESCE_MAX_CHUNK, SHELL_COALESCE_WINDOW),
          Stream.mapEffect(coalesceShellEvents),
          Stream.flatMap(Stream.fromIterable),
        );

      const dispatchBootstrapTurnStart = (
        command: Extract<OrchestrationCommand, { type: "thread.turn.start" }>,
      ): Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError> =>
        Effect.gen(function* () {
          const bootstrap = command.bootstrap;
          const { bootstrap: _bootstrap, ...finalTurnStartCommand } = command;
          let createdThread = false;
          let targetProjectId = bootstrap?.createThread?.projectId;
          let targetProjectCwd = bootstrap?.prepareWorktree?.projectCwd;
          let targetWorktreePath = bootstrap?.createThread?.worktreePath ?? null;

          const cleanupCreatedThread = () =>
            createdThread
              ? serverCommandId("bootstrap-thread-delete").pipe(
                  Effect.flatMap((commandId) =>
                    orchestrationEngine.dispatch({
                      type: "thread.delete",
                      commandId,
                      threadId: command.threadId,
                    }),
                  ),
                  Effect.ignoreCause({ log: true }),
                )
              : Effect.void;

          const bootstrapProgram = Effect.gen(function* () {
            if (bootstrap?.createThread) {
              const created = yield* orchestrationEngine.dispatch({
                type: "thread.create",
                commandId: yield* serverCommandId("bootstrap-thread-create"),
                threadId: command.threadId,
                projectId: bootstrap.createThread.projectId,
                title: bootstrap.createThread.title,
                modelSelection: bootstrap.createThread.modelSelection,
                runtimeMode: bootstrap.createThread.runtimeMode,
                interactionMode: bootstrap.createThread.interactionMode,
                branch: bootstrap.createThread.branch,
                worktreePath: bootstrap.createThread.worktreePath,
                createdAt: bootstrap.createThread.createdAt,
              });
              // The successful create is a fence in the engine command queue:
              // every delete for the prior incarnation committed before it.
              // Drain through that event before setup or turn start can own
              // terminals and provider sessions under the reused thread id.
              yield* threadDeletionReactor.drainThrough(created.sequence);
              createdThread = true;
            }

            if (bootstrap?.prepareWorktree) {
              const worktree = yield* launchWorkspace.createWorktree({
                cwd: bootstrap.prepareWorktree.projectCwd,
                baseRef: bootstrap.prepareWorktree.baseBranch,
                branch: bootstrap.prepareWorktree.branch,
                startFromOrigin: bootstrap.prepareWorktree.startFromOrigin,
                path: null,
              });
              targetWorktreePath = worktree.worktree.path;
              yield* orchestrationEngine.dispatch({
                type: "thread.meta.update",
                commandId: yield* serverCommandId("bootstrap-thread-meta-update"),
                threadId: command.threadId,
                branch: worktree.worktree.refName,
                worktreePath: targetWorktreePath,
              });
              yield* refreshGitStatus(targetWorktreePath);
            }

            if (bootstrap?.runSetupScript && targetWorktreePath) {
              yield* launchWorkspace.startSetup({
                threadId: command.threadId,
                worktreePath: targetWorktreePath,
                ...(targetProjectId ? { projectId: targetProjectId } : {}),
                ...(targetProjectCwd ? { projectCwd: targetProjectCwd } : {}),
              });
            }

            return yield* orchestrationEngine.dispatch(finalTurnStartCommand, commandOptions);
          });

          return yield* bootstrapProgram.pipe(
            Effect.catchCause((cause) => {
              const dispatchError = toBootstrapDispatchCommandCauseError(cause);
              if (Cause.hasInterruptsOnly(cause)) {
                return Effect.fail(dispatchError);
              }
              return cleanupCreatedThread().pipe(Effect.flatMap(() => Effect.fail(dispatchError)));
            }),
          );
        });

      const dispatchNormalizedCommand = (
        normalizedCommand: OrchestrationCommand,
        options?: ReturnType<typeof clientCommandOptions>,
      ): Effect.Effect<
        OrchestrationEngine.CommandDispatchResult,
        OrchestrationDispatchCommandError
      > => {
        const dispatchEffect =
          normalizedCommand.type === "thread.turn.start" && normalizedCommand.bootstrap
            ? dispatchBootstrapTurnStart(normalizedCommand)
            : orchestrationEngine.dispatch(normalizedCommand, options).pipe(
                Effect.tap(({ sequence }) =>
                  normalizedCommand.type === "thread.create" ||
                  normalizedCommand.type === "thread.fork" ||
                  normalizedCommand.type === "thread.side-chat.create"
                    ? threadDeletionReactor.drainThrough(sequence)
                    : Effect.void,
                ),
                Effect.mapError((cause) =>
                  toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
                ),
              );

        const destination =
          normalizedCommand.type === "provider.switch" ||
          normalizedCommand.type === "thread.model-selection.set" ||
          (normalizedCommand.type === "message.dispatch" &&
            normalizedCommand.dispatchMode.type === "restart_active" &&
            ("targetRunId" in normalizedCommand.dispatchMode ||
              normalizedCommand.dispatchMode.sourceProviderInstanceId))
            ? normalizedCommand.modelSelection?.instanceId
            : undefined;
        return startup
          .enqueueCommand(
            destination
              ? Effect.gen(function* () {
                  const target = (yield* providerRegistry.getProviders).find(
                    (provider) => provider.instanceId === destination,
                  );
                  if (!target?.enabled || !target.installed) {
                    return yield* new OrchestrationDispatchCommandError({
                      message: "Select an installed, enabled provider instance.",
                    });
                  }
                  return yield* dispatchEffect;
                })
              : dispatchEffect,
          )
          .pipe(
            Effect.mapError((cause) =>
              toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
            ),
          );
      };

      const loadServerConfig = Effect.gen(function* () {
        const keybindingsConfig = yield* keybindings.loadConfigState;
        const providers = yield* providerRegistry.getProviders;
        const settings = ServerSettings.redactServerSettingsForClient(
          yield* serverSettings.getSettings,
        );
        const descriptor = yield* serverEnvironment.getDescriptor;
        const environment = withEventLogDescriptor(descriptor, orchestrationEngine.eventLog);
        const auth = yield* serverAuth.getDescriptor();
        const availableEditors: ReadonlyArray<EditorId> = yield* resolveAvailableEditorsForConfig(
          externalLauncher.resolveAvailableEditors(),
        );
        const fileManagerRevealKind = availableEditors.includes("file-manager")
          ? yield* resolveFileManagerRevealKindForConfig(
              externalLauncher.resolveFileManagerRevealKind(),
            )
          : undefined;

        return {
          environment,
          auth,
          cwd: config.cwd,
          keybindingsConfigPath: config.keybindingsConfigPath,
          keybindings: keybindingsConfig.keybindings,
          issues: keybindingsConfig.issues,
          providers,
          availableEditors,
          remoteOpenTargets: yield* resolveAvailableEditorsForConfig(
            remoteOpenTargets.resolveTargets(),
          ),
          observability: {
            logsDirectoryPath: config.logsDir,
            localTracingEnabled: true,
            ...(config.otlpTracesUrl !== undefined ? { otlpTracesUrl: config.otlpTracesUrl } : {}),
            otlpTracesEnabled: config.otlpTracesUrl !== undefined,
            ...(config.otlpMetricsUrl !== undefined
              ? { otlpMetricsUrl: config.otlpMetricsUrl }
              : {}),
            otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
          },
          settings,
          ...(fileManagerRevealKind === undefined
            ? {}
            : {
                shellRevealInFileManager: true,
                shellRevealInFileManagerKind: fileManagerRevealKind,
              }),
          threadTextDeltas: true,
          eventLogCursors: !!orchestrationEngine.eventLog,
          threadSnapshotPagination: true,
        };
      });

      const refreshGitStatus = (cwd: string) =>
        vcsStatusBroadcaster
          .refreshStatus(cwd)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

      const automationRpcEffect = <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
        observeRpcEffect(
          method,
          effect.pipe(
            Effect.mapError((cause) =>
              isAutomationRequestError(cause)
                ? cause
                : new AutomationRequestError({
                    code: "automation-operation-failed",
                    message:
                      cause instanceof Error ? cause.message : "Automation operation failed.",
                  }),
            ),
          ),
          { "rpc.aggregate": "automation" },
        );

      return WsRpcGroup.of({
        [AUTOMATION_WS_METHODS.listDefinitions]: (input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.listDefinitions,
            automationService.listDefinitions(input),
          ),
        [AUTOMATION_WS_METHODS.getDefinition]: (input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.getDefinition,
            automationService.getDefinition(input),
          ),
        [AUTOMATION_WS_METHODS.createDefinition]: (input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.createDefinition,
            automationService.createDefinition(input),
          ),
        [AUTOMATION_WS_METHODS.updateDefinition]: (input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.updateDefinition,
            automationService.updateDefinition(input),
          ),
        [AUTOMATION_WS_METHODS.deleteDefinition]: (input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.deleteDefinition,
            automationService.deleteDefinition(input),
          ),
        [AUTOMATION_WS_METHODS.runNow]: (input) =>
          automationRpcEffect(AUTOMATION_WS_METHODS.runNow, automationService.runNow(input)),
        [AUTOMATION_WS_METHODS.cancelRun]: (input) =>
          automationRpcEffect(AUTOMATION_WS_METHODS.cancelRun, automationService.cancelRun(input)),
        [AUTOMATION_WS_METHODS.retryRun]: (input) =>
          automationRpcEffect(AUTOMATION_WS_METHODS.retryRun, automationService.retryRun(input)),
        [AUTOMATION_WS_METHODS.listRuns]: (input) =>
          automationRpcEffect(AUTOMATION_WS_METHODS.listRuns, automationService.listRuns(input)),
        [AUTOMATION_WS_METHODS.getRun]: (input) =>
          automationRpcEffect(AUTOMATION_WS_METHODS.getRun, automationService.getRun(input)),
        [AUTOMATION_WS_METHODS.subscribe]: (_input) =>
          observeRpcStream(AUTOMATION_WS_METHODS.subscribe, automationService.changes, {
            "rpc.aggregate": "automation",
          }),
        [AUTOMATION_WS_METHODS.listTemplates]: (_input) =>
          automationRpcEffect(
            AUTOMATION_WS_METHODS.listTemplates,
            automationService.listTemplates(),
          ),
        [INTEGRATION_WS_METHODS.list]: (_input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.list, integrationService.list, {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.configureLoopAny]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.configureLoopAny,
            integrationService.configureLoopAny(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.testLoopAny]: (_input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.testLoopAny, integrationService.testLoopAny, {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.configureOpenKritt]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.configureOpenKritt,
            integrationService.configureOpenKritt(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.testOpenKritt]: (_input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.testOpenKritt, integrationService.testOpenKritt, {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.refreshOpenKrittCatalog]: (_input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.refreshOpenKrittCatalog,
            integrationService.refreshOpenKrittCatalog,
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.launchOpenKrittScan]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.launchOpenKrittScan,
            integrationService.launchOpenKrittScan(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.pauseOpenKrittScan]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.pauseOpenKrittScan,
            integrationService.pauseOpenKrittScan(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.stopOpenKrittScan]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.stopOpenKrittScan,
            integrationService.stopOpenKrittScan(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.resumeOpenKrittScan]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.resumeOpenKrittScan,
            integrationService.resumeOpenKrittScan(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.listOpenKrittRuns]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.listOpenKrittRuns,
            integrationService.listOpenKrittRuns(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.listOpenKrittFindings]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.listOpenKrittFindings,
            integrationService.listOpenKrittFindings(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.getOpenKrittFinding]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.getOpenKrittFinding,
            integrationService.getOpenKrittFinding(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.launchOpenKrittRemediation]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.launchOpenKrittRemediation,
            integrationService.launchOpenKrittRemediation(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.rescanOpenKritt]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.rescanOpenKritt,
            integrationService.rescanOpenKritt(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.compareOpenKrittScans]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.compareOpenKrittScans,
            integrationService.compareOpenKrittScans(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.previewOpenKrittSnapshot]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.previewOpenKrittSnapshot,
            integrationService.previewOpenKrittSnapshot(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.createOpenKrittSnapshot]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.createOpenKrittSnapshot,
            integrationService.createOpenKrittSnapshot(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.getMonkeyLoopyAuthoringContext]: (_input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.getMonkeyLoopyAuthoringContext,
            integrationService.getMonkeyLoopyAuthoringContext,
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.scaffoldMonkeyLoopy]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.scaffoldMonkeyLoopy,
            integrationService.scaffoldMonkeyLoopy(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.inferMonkeyLoopy]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.inferMonkeyLoopy,
            integrationService.inferMonkeyLoopy(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.validateMonkeyLoopy]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.validateMonkeyLoopy,
            integrationService.validateMonkeyLoopy(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.runMonkeyLoopy]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.runMonkeyLoopy,
            integrationService.runMonkeyLoopy(input),
            { "rpc.aggregate": "integrations" },
          ),
        [INTEGRATION_WS_METHODS.listRuns]: (input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.listRuns, integrationService.listRuns(input), {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.getRun]: (input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.getRun, integrationService.getRun(input), {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.inspectRun]: (input) =>
          observeRpcEffect(
            INTEGRATION_WS_METHODS.inspectRun,
            integrationService.inspectRun(input).pipe(
              Effect.map((inspection) => ({
                ...inspection,
                operations: limitIntegrationRunOperationsToScope(
                  inspection.operations,
                  currentSession.scopes.includes(AuthOrchestrationOperateScope),
                ),
              })),
            ),
            {
              "rpc.aggregate": "integrations",
            },
          ),
        [INTEGRATION_WS_METHODS.cancelRun]: (input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.cancelRun, integrationService.cancelRun(input), {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.resumeRun]: (input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.resumeRun, integrationService.resumeRun(input), {
            "rpc.aggregate": "integrations",
          }),
        [INTEGRATION_WS_METHODS.retryRun]: (input) =>
          observeRpcEffect(INTEGRATION_WS_METHODS.retryRun, integrationService.retryRun(input), {
            "rpc.aggregate": "integrations",
          }),
        [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.dispatchCommand,
            Effect.gen(function* () {
              const intake = yield* normalizeOrReplayDispatch(command, orchestrationEngine).pipe(
                Effect.mapError((cause) =>
                  toDispatchCommandError(cause, "Failed to prepare orchestration command."),
                ),
              );
              if (intake.sequence !== undefined) return { sequence: intake.sequence };
              const normalizedCommand = intake.command;
              // Archive and settle both mean "done with this thread", so a
              // live provider session must not keep running background work
              // (PR monitors, dev servers, subagent fleets) after either
              // lands. The decider rejects settling a starting/running
              // session, so for settle this only ever stops an idle one; a
              // stopped session-set does not count as activity, so the stop
              // cannot un-settle the thread it follows.
              const parkingCommand =
                normalizedCommand.type === "thread.archive" ||
                normalizedCommand.type === "thread.settle"
                  ? normalizedCommand
                  : undefined;
              // Best-effort on purpose: the user's archive/settle must not
              // fail because this cleanup read blipped, so a failed read
              // logs and skips the stop instead of propagating.
              const shouldStopSessionAfterCommand = parkingCommand
                ? yield* projectionSnapshotQuery.getThreadShellById(parkingCommand.threadId).pipe(
                    Effect.map(
                      Option.match({
                        onNone: () => false,
                        onSome: (thread) =>
                          thread.session !== null && thread.session.status !== "stopped",
                      }),
                    ),
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        "failed to read thread session state before session-stop check",
                        { threadId: parkingCommand.threadId, cause },
                      ).pipe(Effect.as(false)),
                    ),
                  )
                : false;
              const result = yield* dispatchWithAttachmentCleanup(
                command,
                normalizedCommand,
                dispatchNormalizedCommand(normalizedCommand, commandOptions),
              );
              if (parkingCommand) {
                const parkingKind = parkingCommand.type === "thread.archive" ? "archive" : "settle";
                if (shouldStopSessionAfterCommand) {
                  yield* Effect.gen(function* () {
                    const stopCommand = yield* normalizeDispatchCommand({
                      type: "thread.session.stop",
                      commandId: CommandId.make(
                        `session-stop-for-${parkingKind}:${parkingCommand.commandId}`,
                      ),
                      threadId: parkingCommand.threadId,
                      createdAt: yield* nowIso,
                      // Check for a user reopening the thread before stopping its provider.
                      ...(parkingKind === "settle"
                        ? { onlyIfSettled: true }
                        : { onlyIfArchived: true }),
                    });

                    yield* dispatchNormalizedCommand(stopCommand);
                  }).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning(`failed to stop provider session during ${parkingKind}`, {
                        threadId: parkingCommand.threadId,
                        cause,
                      }),
                    ),
                  );
                }

                // Terminals are user-opened panes, not thread background
                // work: archive removes the thread from view so they close
                // with it, but a settled thread stays reachable and may be
                // un-settled, so its terminals stay up.
                if (parkingCommand.type === "thread.archive") {
                  yield* terminalManager.close({ threadId: parkingCommand.threadId }).pipe(
                    Effect.catch((error) =>
                      Effect.logWarning("failed to close thread terminals after archive", {
                        threadId: parkingCommand.threadId,
                        error: error.message,
                      }),
                    ),
                  );
                }
              }
              return result;
            }).pipe(
              Effect.mapError((cause) =>
                isOrchestrationDispatchCommandError(cause)
                  ? cause
                  : new OrchestrationDispatchCommandError({
                      message: "Failed to dispatch orchestration command",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        // Resolve the current path on the server. A stale failure or a client
        // request cannot make this endpoint probe an arbitrary file.
        [ORCHESTRATION_WS_METHODS.getWorkspaceStatus]: ({ threadId }) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getWorkspaceStatus,
            Effect.gen(function* () {
              const thread = yield* projectionSnapshotQuery.getThreadShellById(threadId);
              if (Option.isNone(thread)) return null;
              let path = thread.value.worktreePath;
              if (path === null) {
                const project = yield* projectionSnapshotQuery.getProjectShellById(
                  thread.value.projectId,
                );
                if (Option.isNone(project)) return null;
                path = project.value.workspaceRoot;
              }
              return { path, status: yield* workspaceDirectoryStatus(fileSystem, path) };
            }).pipe(Effect.orElseSucceed(() => null)),
            { "rpc.aggregate": "workspace" },
          ),
        [ORCHESTRATION_WS_METHODS.searchThreads]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.searchThreads,
            projectionSnapshotQuery
              .searchThreads(input)
              .pipe(
                Effect.mapError(
                  () =>
                    new OrchestrationSearchThreadsError({ message: "Could not search messages." }),
                ),
              ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getRunHistory]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getRunHistory,
            projectionSnapshotQuery
              .getRunHistory(input)
              .pipe(
                Effect.mapError(
                  () =>
                    new OrchestrationGetRunHistoryError({ message: "Failed to load run history" }),
                ),
              ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeTaskRelationships]: () =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeTaskRelationships,
            subscribeTaskRelationships(orchestrationEngine, projectionSnapshotQuery),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput]: (input) =>
          observeRpcStream(
            ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput,
            peers.output(input),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks]: ({ threadId }) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeDelegatedTasks,
            subscribeDelegatedTasks(threadId, orchestrationEngine, projectionSnapshotQuery),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.stopSubagent]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.stopSubagent,
            input.delegated
              ? serverCommandId("stop-delegated").pipe(
                  Effect.flatMap((id) =>
                    stopDelegatedTask(input, id, orchestrationEngine, projectionSnapshotQuery),
                  ),
                  Effect.catch(() => Effect.succeed("unavailable" as const)),
                )
              : providerService.stopSubagent
                ? providerService
                    .stopSubagent(input)
                    .pipe(Effect.catch(() => Effect.succeed("unavailable" as const)))
                : Effect.succeed("unavailable" as const),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getWorkflowScript]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getWorkflowScript,
            readWorkflowScript({ scriptPath: input.scriptPath }),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getTurnDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getTurnDiff,
            checkpointDiffQuery.getTurnDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetTurnDiffError({
                    message: "Failed to load turn diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getFullThreadDiff,
            checkpointDiffQuery.getFullThreadDiff(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetFullThreadDiffError({
                    message: "Failed to load full thread diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeShell]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeShell,
            Effect.gen(function* () {
              // Attach live delivery before loading a snapshot or draining a
              // replay so events published during either operation are buffered.
              // Coalescing prevents high-frequency activity from serializing a
              // database refetch for every event.
              const live = yield* bufferLiveEvents(
                orchestrationEngine.subscribeDomainEvents.pipe(Effect.map(Stream.map(shellChange))),
              );
              const liveAfter = (sequence: number) =>
                coalesceShellStream(
                  live.pipe(
                    Stream.filter((event) => event.sequence > sequence),
                    Stream.mapError(resumeAfterOverflow),
                  ),
                );

              const loadSnapshot = projectionSnapshotQuery.getShellSnapshot().pipe(
                Effect.tapError((cause) =>
                  Effect.logError("orchestration shell snapshot load failed", { cause }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationGetSnapshotError({
                      message: "Failed to load orchestration shell snapshot",
                      cause,
                    }),
                ),
              );

              if (
                input.afterSequence !== undefined &&
                canReplay(orchestrationEngine.eventLog, input)
              ) {
                const head = yield* orchestrationEngine.latestSequence;
                const changes = yield* orchestrationEngine
                  .replayShell(input.afterSequence, head)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new OrchestrationGetSnapshotError({
                          message: "Failed to replay orchestration shell events",
                          cause,
                        }),
                    ),
                  );
                if (changes !== undefined) {
                  // A checkout can change remote identity without an event.
                  // Never send any replay rows before deciding to refuse it.
                  if (input.httpSnapshotFallback && input.knownProjectIdentities !== undefined) {
                    if (!projectionSnapshotQuery.getShellProjects)
                      return Stream.make({ kind: "snapshot-required" as const });
                    const projects = yield* projectionSnapshotQuery
                      .getShellProjects()
                      .pipe(Effect.orElseSucceed(() => undefined));
                    if (
                      !projects ||
                      projectIdentitiesDigest(projects) !== input.knownProjectIdentities
                    )
                      return Stream.make({ kind: "snapshot-required" as const });
                  }
                  const rows = yield* coalesceShellEvents(changes);
                  return shellStreamForSubscriber(
                    synchronizedStream(
                      Stream.fromIterable(rows),
                      liveAfter(head),
                      orchestrationEngine.eventLog,
                      input,
                      head,
                    ),
                    input,
                  );
                }
              }
              if (input.httpSnapshotFallback && input.afterSequence !== undefined)
                return Stream.make({ kind: "snapshot-required" as const });
              const snapshot = yield* loadSnapshot;
              return shellStreamForSubscriber(
                synchronizedStream(
                  Stream.make({
                    kind: "snapshot" as const,
                    snapshot: {
                      ...snapshot,
                      projectIdentities: projectIdentitiesDigest(snapshot.projects),
                      ...logIdentity(orchestrationEngine.eventLog),
                    },
                  }),
                  liveAfter(snapshot.snapshotSequence),
                  orchestrationEngine.eventLog,
                  input,
                  snapshot.snapshotSequence,
                ),
                input,
              );
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot,
            projectionSnapshotQuery.getArchivedShellSnapshot().pipe(
              Effect.map((snapshot) => ({ ...snapshot, ...shellWireMarkers(input) })),
              Effect.tapError((cause) =>
                Effect.logError("orchestration archived shell snapshot load failed", { cause }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetSnapshotError({
                    message: "Failed to load archived orchestration shell snapshot",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeThread]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeThread,
            Effect.gen(function* () {
              const encode = <E, R>(stream: Stream.Stream<OrchestrationThreadStreamItem, E, R>) =>
                withLiveTextDeltas(stream, input);
              const isThisThreadDetailEvent = (event: OrchestrationEvent) =>
                event.aggregateKind === "thread" &&
                event.aggregateId === input.threadId &&
                isThreadDetailEvent(event);

              // Filter before charging this thread's budget. Unrelated threads
              // must never push an idle subscription off its cursor.
              const live = yield* bufferLiveEvents(
                orchestrationEngine.subscribeDomainEvents.pipe(
                  Effect.map(Stream.filter(isThisThreadDetailEvent)),
                ),
                { latestKey: liveToolUpdateKey },
              );
              const toItem = (event: OrchestrationEvent) => ({
                kind: "event" as const,
                event: projectActivityEvent(event),
              });
              const liveAfter = (sequence: number) =>
                live.pipe(
                  Stream.filter((event) => event.sequence > sequence),
                  Stream.map(toItem),
                  Stream.mapError(resumeAfterOverflow),
                );
              if (
                input.afterSequence !== undefined &&
                canReplay(orchestrationEngine.eventLog, input)
              ) {
                const head = yield* orchestrationEngine.latestSequence;
                const replay = yield* orchestrationEngine
                  .replayThread(input.threadId, input.afterSequence, head)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new OrchestrationGetSnapshotError({
                          message: `Failed to replay thread ${input.threadId} events`,
                          cause,
                        }),
                    ),
                  );
                if (replay !== undefined) {
                  // Headers and JSON escaping can push a small stored replay
                  // past the wire budget. Decide before emitting the first item.
                  const items = [];
                  let bytes = 0;
                  for (const event of replay) {
                    const item = toItem(event);
                    bytes += estimateSerializedBytes(item);
                    if (bytes > 1_048_576) break;
                    items.push(item);
                  }
                  if (items.length === replay.length)
                    return encode(
                      synchronizedStream(
                        Stream.fromIterable(items),
                        liveAfter(head),
                        orchestrationEngine.eventLog,
                        input,
                        head,
                      ),
                    );
                }
              }

              const snapshot = yield* projectionSnapshotQuery
                .getThreadDetailSnapshot(
                  input.threadId,
                  input.turnLimit === undefined ? undefined : { turnLimit: input.turnLimit },
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationGetSnapshotError({
                        message: `Failed to load thread ${input.threadId}`,
                        cause,
                      }),
                  ),
                );

              if (Option.isNone(snapshot)) {
                if (input.requestCompletionMarker && input.afterSequence !== undefined)
                  return Stream.succeed<OrchestrationThreadStreamItem>({ kind: "thread-missing" });
                return yield* new OrchestrationGetSnapshotError({
                  message: `Thread ${input.threadId} was not found`,
                  cause: input.threadId,
                });
              }

              return encode(
                synchronizedStream(
                  Stream.make({
                    kind: "snapshot" as const,
                    snapshot: {
                      ...projectThreadDetailSnapshot(snapshot.value),
                      ...logIdentity(orchestrationEngine.eventLog),
                    },
                    ...(input.acceptCompactIds ? { idTable: true as const } : {}),
                  }),
                  liveAfter(snapshot.value.snapshotSequence),
                  orchestrationEngine.eventLog,
                  input,
                  snapshot.value.snapshotSequence,
                ),
              );
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.serverProbe]: (_input) =>
          observeRpcEffect(WS_METHODS.serverProbe, Effect.succeed({}), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetConfig]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetConfig, loadServerConfig, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverRefreshProviders]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverRefreshProviders,
            (input.instanceId !== undefined
              ? providerRegistry.refreshInstance(input.instanceId)
              : providerRegistry.refresh()
            ).pipe(Effect.map((providers) => ({ providers }))),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpdateProvider]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateProvider,
            providerMaintenanceRunner.updateProvider(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverUpdateServer]: (input) =>
          observeRpcEffect(WS_METHODS.serverUpdateServer, serverSelfUpdate.update(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
          observeRpcStream(
            WS_METHODS.serverUpdateServerWithProgress,
            Stream.callback<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>((queue) =>
              serverSelfUpdate
                .update(input, (stage) =>
                  Queue.offer(queue, { type: "progress", stage }).pipe(Effect.asVoid),
                )
                .pipe(
                  Effect.flatMap((result) => Queue.offer(queue, { type: "complete", result })),
                  Effect.catchTags({
                    ServerSelfUpdateError: (error) => Queue.fail(queue, error),
                  }),
                  Effect.andThen(Queue.end(queue)),
                  Effect.forkScoped,
                ),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpsertKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverUpsertKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.upsertKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRemoveKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverRemoveKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.removeKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetSettings]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetSettings,
            serverSettings.getSettings.pipe(
              Effect.map(ServerSettings.redactServerSettingsForClient),
            ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.toolsAgentMcpServers]: () =>
          observeRpcEffect(
            WS_METHODS.toolsAgentMcpServers,
            serverSettings.getSettings.pipe(
              Effect.map(deriveProviderInstanceConfigMap),
              Effect.flatMap((instances) => listAgentMcpServers(fileSystem, instances)),
              Effect.provideService(Path.Path, path),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpdateSettings]: ({ patch }) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateSettings,
            serverSettings
              .updateSettings(patch)
              .pipe(Effect.map(ServerSettings.redactServerSettingsForClient)),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverDiscoverSourceControl]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverDiscoverSourceControl,
            sourceControlDiscovery.discover,
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetTraceDiagnostics,
            TraceDiagnostics.readTraceDiagnostics({
              traceFilePath: config.serverTracePath,
              maxFiles: config.traceMaxFiles,
            }),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetProcessDiagnostics, processDiagnostics.read, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetProcessResourceHistory,
            processResourceMonitor.readHistory(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetUsageSummary]: (input) =>
          observeRpcEffect(WS_METHODS.serverGetUsageSummary, usage.readSummary(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverSignalProcess]: (input) =>
          observeRpcEffect(WS_METHODS.serverSignalProcess, processDiagnostics.signal(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.cloudGetRelayClientStatus]: (_input) =>
          observeRpcEffect(WS_METHODS.cloudGetRelayClientStatus, relayClient.resolve, {
            "rpc.aggregate": "cloud",
          }),
        [WS_METHODS.cloudInstallRelayClient]: (_input) =>
          observeRpcStream(
            WS_METHODS.cloudInstallRelayClient,
            Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>(
              (queue) =>
                relayClient
                  .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
                  .pipe(
                    Effect.flatMap((status) =>
                      Queue.offer(queue, {
                        type: "complete",
                        status,
                      }),
                    ),
                    Effect.catchTag("RelayClientInstallError", (error) =>
                      Queue.fail(
                        queue,
                        new RelayClientInstallFailedError({
                          reason: error.reason,
                          message: error.message,
                        }),
                      ),
                    ),
                    Effect.andThen(Queue.end(queue)),
                    Effect.forkScoped,
                  ),
            ),
            { "rpc.aggregate": "cloud" },
          ),
        [WS_METHODS.pullRequestsList]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsList, pullRequests.list(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsListStats]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsListStats, pullRequests.listStats(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsDetail]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsDetail, pullRequests.detail(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsActivity]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsActivity, pullRequests.activity(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsDiffFileContents,
            pullRequests.diffFileContents(input),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsRunAction]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsRunAction, pullRequests.runAction(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsUpdate]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsUpdate, pullRequests.update(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsComment]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsComment, pullRequests.comment(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsUpdateComment]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsUpdateComment,
            pullRequests.updateComment(input),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsSubmitReview]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsSubmitReview, pullRequests.submitReview(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsReplyToThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsReplyToThread,
            pullRequests.replyToThread(input),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSetThreadResolution,
            pullRequests.setThreadResolution(input),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetReaction]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsSetReaction, pullRequests.setReaction(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsInvalidate]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsInvalidate, pullRequests.invalidate(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsReviewerCandidates,
            pullRequests.reviewerCandidates(input),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsRequestReviewers,
            pullRequests.requestReviewers(input),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.sourceControlLookupRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlLookupRepository,
            sourceControlRepositories.lookupRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlCloneRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlCloneRepository,
            sourceControlRepositories.cloneRepository(input),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlPublishRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlPublishRepository,
            sourceControlRepositories
              .publishRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.projectsSearchEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchEntries,
            workspaceEntries.search(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectSearchEntriesError({
                    cwd: input.cwd,
                    queryLength: input.query.length,
                    limit: input.limit,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsListEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsListEntries,
            workspaceEntries.list(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectListEntriesError({
                    ...input,
                    ...projectEntriesFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsEnsureScratch]: () =>
          observeRpcEffect(
            WS_METHODS.projectsEnsureScratch,
            managedFolders
              .ensure(orchestrationEngine, projectionSnapshotQuery)
              .pipe(
                Effect.mapError((cause) =>
                  toDispatchCommandError(cause, "Could not open No project."),
                ),
              ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsReadFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsReadFile,
            workspaceFileSystem.readFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectReadFileError({
                    ...input,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsWriteFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsWriteFile,
            workspaceFileSystem.writeFile(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProjectWriteFileError({
                    cwd: input.cwd,
                    relativePath: input.relativePath,
                    ...projectFileFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.shellOpenInEditor]: (input) =>
          observeRpcEffect(WS_METHODS.shellOpenInEditor, externalLauncher.launchEditor(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.filesystemBrowse]: (input) =>
          observeRpcEffect(
            WS_METHODS.filesystemBrowse,
            workspaceEntries.browse(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemBrowseError({
                    ...input,
                    ...filesystemBrowseFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.attachmentsCreateUploadUrl]: (input) =>
          observeRpcEffect(WS_METHODS.attachmentsCreateUploadUrl, issueAttachmentUploadUrl(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.attachmentsDelete]: (input) =>
          observeRpcEffect(
            WS_METHODS.attachmentsDelete,
            deletePendingAttachment(input.attachmentId),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.assetsCreateUrl]: (input) =>
          observeRpcEffect(
            WS_METHODS.assetsCreateUrl,
            Effect.gen(function* () {
              if (input.resource._tag === "attachment") {
                return yield* issueAssetUrl({ resource: input.resource });
              }
              if (input.resource._tag === "project-favicon") {
                const project = yield* projectionSnapshotQuery
                  .getActiveProjectByWorkspaceRoot(input.resource.cwd)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new AssetWorkspaceContextResolutionError({
                          resource: input.resource,
                          cause,
                        }),
                    ),
                  );
                if (Option.isNone(project)) {
                  return yield* new AssetWorkspaceContextNotFoundError({
                    resource: input.resource,
                  });
                }
                return yield* issueAssetUrl({
                  resource: input.resource,
                  ...(project.value.faviconPath
                    ? { projectFaviconPath: project.value.faviconPath }
                    : {}),
                });
              }
              const thread = yield* projectionSnapshotQuery
                .getThreadShellById(input.resource.threadId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(thread)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              const project = yield* projectionSnapshotQuery
                .getProjectShellById(thread.value.projectId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(project)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              return yield* issueAssetUrl({
                resource: input.resource,
                workspaceRoot: thread.value.worktreePath ?? project.value.workspaceRoot,
              });
            }),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.subscribeVcsStatus]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeVcsStatus,
            vcsStatusBroadcaster.streamStatus(input, {
              automaticRemoteRefreshInterval: automaticGitFetchInterval,
            }),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsRefreshStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRefreshStatus,
            vcsStatusBroadcaster.refreshStatus(input.cwd),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsPull]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsPull,
            gitWorkflow.pullCurrentBranch(input.cwd).pipe(
              Effect.matchCauseEffect({
                onFailure: (cause) => Effect.failCause(cause),
                onSuccess: (result) =>
                  refreshGitStatus(input.cwd).pipe(Effect.ignore({ log: true }), Effect.as(result)),
              }),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.gitRunStackedAction]: (input) =>
          observeRpcStream(
            WS_METHODS.gitRunStackedAction,
            Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
              gitWorkflow
                .runStackedAction(input, {
                  actionId: input.actionId,
                  progressReporter: {
                    publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
                  },
                })
                .pipe(
                  Effect.matchCauseEffect({
                    onFailure: (cause) => Queue.failCause(queue, cause),
                    onSuccess: () =>
                      refreshGitStatus(input.cwd).pipe(
                        Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                      ),
                  }),
                ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.gitResolvePullRequest]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitResolvePullRequest,
            gitWorkflow.resolvePullRequest(input),
            {
              "rpc.aggregate": "git",
            },
          ),
        [WS_METHODS.gitPreparePullRequestThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitPreparePullRequestThread,
            gitWorkflow
              .preparePullRequestThread(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.vcsListRefs]: (input) =>
          observeRpcEffect(WS_METHODS.vcsListRefs, gitWorkflow.listRefs(input), {
            "rpc.aggregate": "vcs",
          }),
        [WS_METHODS.vcsCreateWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateWorktree,
            gitWorkflow.createWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsRemoveWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRemoveWorktree,
            gitWorkflow.removeWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsCreateRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateRef,
            gitWorkflow.createRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsSwitchRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsSwitchRef,
            gitWorkflow.switchRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsInit]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsInit,
            vcsProvisioning
              .initRepository(input)
              .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.reviewGetDiffPreview]: (input) =>
          observeRpcEffect(WS_METHODS.reviewGetDiffPreview, review.getDiffPreview(input), {
            "rpc.aggregate": "review",
          }),
        [WS_METHODS.terminalOpen]: (input) =>
          observeRpcEffect(WS_METHODS.terminalOpen, terminalManager.open(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalAttach]: (input) =>
          observeRpcStream(
            WS_METHODS.terminalAttach,
            Stream.callback<TerminalAttachStreamEvent, TerminalError>((queue) =>
              Effect.acquireRelease(
                terminalManager.attachStream(input, (event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.terminalWrite]: (input) =>
          observeRpcEffect(WS_METHODS.terminalWrite, terminalManager.write(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalResize]: (input) =>
          observeRpcEffect(WS_METHODS.terminalResize, terminalManager.resize(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClear]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClear, terminalManager.clear(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalRestart]: (input) =>
          observeRpcEffect(WS_METHODS.terminalRestart, terminalManager.restart(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClose]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClose, terminalManager.close(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.subscribeTerminalEvents]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalEvents,
            Stream.callback<TerminalEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribe((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalMetadata,
            Stream.callback<TerminalMetadataStreamEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.previewOpen]: (input) =>
          observeRpcEffect(WS_METHODS.previewOpen, previewManager.open(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewNavigate]: (input) =>
          observeRpcEffect(WS_METHODS.previewNavigate, previewManager.navigate(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewResize]: (input) =>
          observeRpcEffect(WS_METHODS.previewResize, previewManager.resize(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewRefresh]: (input) =>
          observeRpcEffect(WS_METHODS.previewRefresh, previewManager.refresh(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewClose]: (input) =>
          observeRpcEffect(WS_METHODS.previewClose, previewManager.close(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewList]: (input) =>
          observeRpcEffect(WS_METHODS.previewList, previewManager.list(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewReportStatus]: (input) =>
          observeRpcEffect(WS_METHODS.previewReportStatus, previewManager.reportStatus(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewAutomationConnect]: (input) =>
          observeRpcStreamEffect(
            WS_METHODS.previewAutomationConnect,
            previewAutomationBroker.connect(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.previewAutomationRespond]: (input) =>
          observeRpcEffect(
            WS_METHODS.previewAutomationRespond,
            previewAutomationBroker.respond(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.previewAutomationFocusHost]: (input) =>
          observeRpcEffect(
            WS_METHODS.previewAutomationFocusHost,
            previewAutomationBroker.focusHost(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.subscribePreviewEvents]: (_input) =>
          observeRpcStream(WS_METHODS.subscribePreviewEvents, previewManager.events, {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.subscribeDiscoveredLocalServers]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeDiscoveredLocalServers,
            Stream.callback<DiscoveredLocalServerList>((queue) =>
              Effect.gen(function* () {
                yield* portDiscovery.retain;
                const initial = yield* portDiscovery.scan();
                const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
                yield* Queue.offer(queue, {
                  servers: initial,
                  scannedAt: initialScannedAt,
                });
                yield* portDiscovery.subscribe((servers) =>
                  Effect.gen(function* () {
                    const scannedAt = DateTime.formatIso(yield* DateTime.now);
                    yield* Queue.offer(queue, { servers, scannedAt });
                  }),
                );
              }),
            ),
            { "rpc.aggregate": "preview" },
          ),
        [WS_METHODS.subscribeServerConfig]: (input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerConfig,
            Effect.gen(function* () {
              const keybindingsUpdates = keybindings.streamChanges.pipe(
                Stream.map((event) => ({
                  version: 1 as const,
                  type: "keybindingsUpdated" as const,
                  payload: {
                    keybindings: event.keybindings,
                    issues: event.issues,
                  },
                })),
              );
              const settingsUpdates = serverSettings.streamChanges.pipe(
                Stream.map((settings) => ServerSettings.redactServerSettingsForClient(settings)),
                Stream.map((settings) => ({
                  version: 1 as const,
                  type: "settingsUpdated" as const,
                  payload: { settings },
                })),
              );

              yield* providerRegistry
                .refresh()
                .pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

              const config = yield* loadServerConfig;
              const providerStatuses = providerRegistry.streamChanges.pipe(
                Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
                Stream.mapAccum(
                  () => config.providers,
                  (previous, providers) => {
                    const update = providerStatusUpdate(previous, providers, input);
                    return [providers, update ? [update] : []] as const;
                  },
                ),
              );
              const liveUpdates = Stream.merge(
                keybindingsUpdates,
                Stream.merge(providerStatuses, settingsUpdates),
              );

              const snapshot =
                input.knownConfigDigest !== undefined &&
                input.knownConfigDigest === serverConfigSnapshotDigest(config)
                  ? serverConfigSnapshotUnchangedEvent(config)
                  : { version: 1 as const, type: "snapshot" as const, config };
              return Stream.concat(Stream.make(snapshot), liveUpdates);
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeProviderUsageLimits]: (_input) =>
          observeRpcStream(WS_METHODS.subscribeProviderUsageLimits, providerUsageLimits.changes, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.subscribeServerLifecycle]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerLifecycle,
            Effect.gen(function* () {
              const snapshot = yield* lifecycleEvents.snapshot;
              const snapshotEvents = Array.from(snapshot.events).toSorted(
                (left, right) => left.sequence - right.sequence,
              );
              const liveEvents = lifecycleEvents.stream.pipe(
                Stream.filter((event) => event.sequence > snapshot.sequence),
              );
              return Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeAuthAccess]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeAuthAccess,
            Effect.gen(function* () {
              const initialSnapshot = yield* loadAuthAccessSnapshot();
              const revisionRef = yield* Ref.make(1);
              const accessChanges: Stream.Stream<
                PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
              > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

              const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
                Stream.mapEffect((change) =>
                  Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                    Effect.map((revision) =>
                      toAuthAccessStreamEvent(change, revision, currentSessionId),
                    ),
                  ),
                ),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  revision: 1,
                  type: "snapshot" as const,
                  payload: initialSnapshot,
                }),
                liveEvents,
              );
            }),
            { "rpc.aggregate": "auth" },
          ),
      });
    }),
  );

export const websocketRpcRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const peers = yield* PeerLinks;
    const previewAutomationBroker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const pullRequests = yield* PullRequestService.PullRequestService;
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        const commandOptions = Option.match(HttpServerRequest.toURL(request), {
          onNone: () => undefined,
          onSome: ({ searchParams }) =>
            clientCommandOptions(
              searchParams.get("clientSurface"),
              searchParams.get("clientAppVersion"),
            ),
        });
        const rpcWebSocketHttpEffect = yield* RpcServer.toHttpEffectWebsocket(WsRpcGroup, {
          disableTracing: true,
        }).pipe(
          Effect.provide(
            makeWsRpcLayer(commandOptions, session, previewAutomationBroker).pipe(
              Layer.provide(Layer.succeed(PeerLinks, peers)),
              Layer.provideMerge(RpcSerialization.layerJson),
              Layer.provide(ProviderMaintenanceRunner.layer),
              Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
              Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
              Layer.provide(
                SourceControlDiscovery.layer.pipe(
                  Layer.provide(
                    SourceControlProviderRegistry.layer.pipe(
                      Layer.provide(
                        Layer.mergeAll(
                          AzureDevOpsCli.layer,
                          BitbucketApi.layer,
                          GitHubCli.layer,
                          GitLabCli.layer,
                        ),
                      ),
                      Layer.provideMerge(GitVcsDriver.layer),
                      Layer.provide(
                        VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                      ),
                    ),
                  ),
                  Layer.provide(VcsProcess.layer),
                ),
              ),
            ),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () => rpcWebSocketHttpEffect,
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
);
