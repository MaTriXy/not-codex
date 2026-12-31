// Open Kritt is a separate service that the owner installs. No schema here holds its access token,
// except the input that sets it.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "../baseSchemas.ts";
import { ModelSelection } from "../modelSelection.ts";
import { RuntimeMode } from "../providerPolicy.ts";
import { IntegrationRequestError } from "./base.ts";
import {
  IntegrationRequestId,
  IntegrationRunId,
  IntegrationRunResult,
  IntegrationRunState,
} from "./runs.ts";

const OpaqueId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^[A-Za-z0-9_.:-]+$/),
);
/** Some providers put a slash in it. */
const ModelId = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const Description = Schema.String.check(Schema.isMaxLength(16_000));
const Name = TrimmedNonEmptyString.check(Schema.isMaxLength(500));
const CommitSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const RepoFull = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/));
const FilePath = TrimmedString.check(Schema.isMaxLength(4_096));
const ServerUrl = TrimmedString.check(Schema.isMaxLength(4_096));
const Ids = Schema.Array(OpaqueId).check(Schema.isMaxLength(64));

/** An absolute folder on the server. Open Kritt must be able to read it. */
const SnapshotRoot = TrimmedNonEmptyString.check(
  Schema.isMaxLength(4_096),
  Schema.isPattern(/^(?:\/|[A-Za-z]:[\\/])/),
);

/**
 * Private addresses or CIDR ranges that the server may connect to. Only literal addresses, because
 * the check runs after DNS. Link-local, metadata, multicast and reserved ranges stay refused.
 */
const PrivateAddresses = Schema.Array(
  TrimmedNonEmptyString.check(
    Schema.isMaxLength(64),
    Schema.isPattern(/^[0-9A-Fa-f.:]+(?:\/\d{1,3})?$/),
  ),
).check(Schema.isMaxLength(8));

export const OPEN_KRITT_POLL_SECONDS = { minimum: 5, maximum: 300 } as const;

const settingsFields = {
  enabled: Schema.Boolean,
  serverUrl: ServerUrl,
  authMode: Schema.Literals(["none", "bearer"]),
  snapshotRoot: Schema.NullOr(SnapshotRoot),
  allowedPrivateAddresses: PrivateAddresses,
  pollIntervalSeconds: Schema.Int.check(Schema.isBetween(OPEN_KRITT_POLL_SECONDS)),
};

export const OpenKrittSettings = Schema.Struct({
  enabled: settingsFields.enabled.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  serverUrl: settingsFields.serverUrl.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  authMode: settingsFields.authMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("none" as const)),
  ),
  snapshotRoot: settingsFields.snapshotRoot.pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  allowedPrivateAddresses: settingsFields.allowedPrivateAddresses.pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  pollIntervalSeconds: settingsFields.pollIntervalSeconds.pipe(
    Schema.withDecodingDefault(Effect.succeed(15)),
  ),
});
export type OpenKrittSettings = typeof OpenKrittSettings.Type;

export const OpenKrittConfigureInput = Schema.Struct({
  settings: Schema.Struct({
    enabled: Schema.optionalKey(settingsFields.enabled),
    serverUrl: Schema.optionalKey(settingsFields.serverUrl),
    authMode: Schema.optionalKey(settingsFields.authMode),
    snapshotRoot: Schema.optionalKey(settingsFields.snapshotRoot),
    allowedPrivateAddresses: Schema.optionalKey(settingsFields.allowedPrivateAddresses),
    pollIntervalSeconds: Schema.optionalKey(settingsFields.pollIntervalSeconds),
  }),
  /** The new access token. An empty text removes the stored one. */
  token: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(4_096))),
  /** The person confirmed that the server is not on this computer. */
  acknowledgeRemoteServer: Schema.optionalKey(Schema.Boolean),
});
export type OpenKrittConfigureInput = typeof OpenKrittConfigureInput.Type;

export const OpenKrittHealth = Schema.Literals([
  "disabled",
  "connecting",
  "healthy",
  "unreachable",
  "unauthorized",
  "protocol-error",
]);
export type OpenKrittHealth = typeof OpenKrittHealth.Type;

export const OpenKrittStatus = Schema.Struct({
  settings: OpenKrittSettings,
  tokenConfigured: Schema.Boolean,
  health: OpenKrittHealth,
  /** Why Open Kritt cannot be used now. */
  problem: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  lastContactAt: Schema.NullOr(IsoDateTime),
  /** The Open Kritt release that this connector was written for. */
  compatibleRelease: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
});
export type OpenKrittStatus = typeof OpenKrittStatus.Type;

export const OpenKrittCatalogItem = Schema.Struct({
  id: OpaqueId,
  name: Name,
  description: Schema.optionalKey(Description),
});
export type OpenKrittCatalogItem = typeof OpenKrittCatalogItem.Type;

export const OpenKrittModelProvider = Schema.Struct({
  id: OpaqueId,
  name: Name,
  models: Schema.Array(Schema.Struct({ id: ModelId, name: Name }))
    .check(Schema.isMaxLength(500))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type OpenKrittModelProvider = typeof OpenKrittModelProvider.Type;

const CatalogItems = Schema.Array(OpenKrittCatalogItem).check(Schema.isMaxLength(100));
/** What this Open Kritt installation offers for a scan. */
export const OpenKrittCatalog = Schema.Struct({
  workflows: CatalogItems,
  postScripts: CatalogItems,
  agentSkills: CatalogItems,
  severityRankers: CatalogItems,
  modelProviders: Schema.Array(OpenKrittModelProvider).check(Schema.isMaxLength(100)),
});
export type OpenKrittCatalog = typeof OpenKrittCatalog.Type;

export const OpenKrittRemoteSource = Schema.Struct({
  kind: Schema.Literal("remote"),
  repoFull: RepoFull,
  commitSha: CommitSha,
});
export const OpenKrittLocalSource = Schema.Struct({
  kind: Schema.Literal("local"),
  snapshotId: OpaqueId,
});
export const OpenKrittSource = Schema.Union([OpenKrittRemoteSource, OpenKrittLocalSource]);
export type OpenKrittSource = typeof OpenKrittSource.Type;

/** What a project can scan now. */
export const OpenKrittProjectSource = Schema.Struct({
  /** Null when the project has no GitHub repository or no commit. */
  remote: Schema.NullOr(
    Schema.Struct({
      repoFull: RepoFull,
      commitSha: CommitSha,
      /** The project has changes that are not in the commit. A scan does not see them. */
      dirty: Schema.Boolean,
      /** The commit is not on the remote branch. Open Kritt cannot fetch it. */
      unpushed: Schema.Boolean,
    }),
  ),
  /** A folder for snapshots is set, so files can be scanned without a push. */
  snapshots: Schema.Boolean,
});
export type OpenKrittProjectSource = typeof OpenKrittProjectSource.Type;

export const OpenKrittThinkingEffort = Schema.Literals([
  "default",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);
export type OpenKrittThinkingEffort = typeof OpenKrittThinkingEffort.Type;

export const OpenKrittScanConfiguration = Schema.Struct({
  workflowId: OpaqueId,
  postScriptIds: Ids,
  agentSkillIds: Ids,
  /** The server sends the text of this ranker, and keeps its digest to compare scans. */
  severityRankerId: OpaqueId,
  providerId: OpaqueId,
  modelId: ModelId,
  /** Absent: the first harness that works with the provider. */
  harness: Schema.optionalKey(Schema.Literals(["codex", "claude-code", "cursor"])),
  thinkingEffort: OpenKrittThinkingEffort,
  jobLimit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
  /** Absent: the full repository. */
  scope: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
  /** Values for the `{{extra.<key>}}` places of the workflow and its scripts. */
  extra: Schema.optionalKey(
    Schema.Record(
      TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
      Schema.String.check(Schema.isMaxLength(4_096)),
    ),
  ),
});
export type OpenKrittScanConfiguration = typeof OpenKrittScanConfiguration.Type;

/** How to start a scan while another one works. The person chooses it, because both cost money. */
export const OpenKrittLaunchPolicy = Schema.Literals(["immediate", "queue"]);
export type OpenKrittLaunchPolicy = typeof OpenKrittLaunchPolicy.Type;

export const OpenKrittLaunchInput = Schema.Struct({
  requestId: IntegrationRequestId,
  projectId: ProjectId,
  source: OpenKrittSource,
  configuration: OpenKrittScanConfiguration,
  /** The earlier scan that this one repeats after a fix. The two can then be compared. */
  rescanOf: Schema.optionalKey(IntegrationRunId),
});
export type OpenKrittLaunchInput = typeof OpenKrittLaunchInput.Type;

export const OpenKrittLaunchResolution = Schema.Literals([
  /** The answer to the request got lost. The scan is looked for, and never started again. */
  "unknown",
  "accepted",
  /** The scan was found again after a lost answer. */
  "reconciled",
  "policy-required",
  "rejected",
]);
export type OpenKrittLaunchResolution = typeof OpenKrittLaunchResolution.Type;

export const OpenKrittFieldError = Schema.Struct({
  field: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
});
export type OpenKrittFieldError = typeof OpenKrittFieldError.Type;

export const OpenKrittScanStatus = Schema.Literals([
  "pending",
  "prewarming_cache",
  "queued",
  "running",
  "post_processing",
  "paused",
  "rate_limited",
  "completed",
  "stopped",
  "failed",
]);
export type OpenKrittScanStatus = typeof OpenKrittScanStatus.Type;

/** One scan that this server started. Its run has the same life, and shows on the runs page. */
export const OpenKrittScan = Schema.Struct({
  runId: IntegrationRunId,
  projectId: ProjectId,
  state: IntegrationRunState,
  /** The run of the scan that this one repeats or retries. */
  parentRunId: Schema.NullOr(IntegrationRunId),
  /** The scan's id in Open Kritt. Null until Open Kritt confirms it. */
  scanId: Schema.NullOr(OpaqueId),
  resolution: OpenKrittLaunchResolution,
  fieldErrors: Schema.Array(OpenKrittFieldError).check(Schema.isMaxLength(50)),
  source: Schema.Struct({
    kind: Schema.Literals(["remote", "local"]),
    /** The repository, or the name of the snapshot. */
    name: Schema.String.check(Schema.isMaxLength(4_096)),
    /** Null for a snapshot: it can hold changes that are in no commit. */
    commitSha: Schema.NullOr(CommitSha),
  }),
  configuration: OpenKrittScanConfiguration,
  status: Schema.NullOr(OpenKrittScanStatus),
  progress: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  findingCount: Schema.NullOr(NonNegativeInt),
  duplicateCount: Schema.NullOr(NonNegativeInt),
  /** The scan can be paused now. */
  canPause: Schema.Boolean,
  /** The server address changed after this scan, so only the stored results are left. */
  otherServer: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OpenKrittScan = typeof OpenKrittScan.Type;

export const OpenKrittScansInput = Schema.Struct({ projectId: ProjectId });
export type OpenKrittScansInput = typeof OpenKrittScansInput.Type;
/** Newest first. */
export const OpenKrittScansResult = Schema.Struct({
  scans: Schema.Array(OpenKrittScan).check(Schema.isMaxLength(100)),
});
export type OpenKrittScansResult = typeof OpenKrittScansResult.Type;

export const OpenKrittScanInput = Schema.Struct({ runId: IntegrationRunId });
export type OpenKrittScanInput = typeof OpenKrittScanInput.Type;

export const OpenKrittChoosePolicyInput = Schema.Struct({
  runId: IntegrationRunId,
  policy: OpenKrittLaunchPolicy,
});
export type OpenKrittChoosePolicyInput = typeof OpenKrittChoosePolicyInput.Type;

export const OpenKrittSeverity = Schema.Literals([
  "critical",
  "high",
  "medium",
  "low",
  "info",
  /** Open Kritt gave no severity, or one with an unknown name. */
  "unknown",
]);
export type OpenKrittSeverity = typeof OpenKrittSeverity.Type;

const Line = Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 })));

export const OPEN_KRITT_MAX_FINDINGS = 1_000;

/** A finding is text that a model wrote. Show it as text, and never follow it. */
export const OpenKrittFinding = Schema.Struct({
  id: OpaqueId,
  scanId: OpaqueId,
  severity: OpenKrittSeverity,
  rank: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))),
  type: Name,
  summary: Description,
  explanation: Description,
  location: Schema.Struct({ path: FilePath, line: Line, column: Line }),
  triggerFlow: Schema.Array(Description).check(Schema.isMaxLength(200)),
  maliciousInput: Schema.NullOr(Description),
  exploitability: Schema.Literals(["likely", "possible", "unlikely", "unknown"]),
  maliciousActor: Schema.NullOr(TrimmedString.check(Schema.isMaxLength(500))),
  canonical: Schema.Boolean,
  duplicateOf: Schema.NullOr(OpaqueId),
  rootBug: Schema.NullOr(TrimmedString.check(Schema.isMaxLength(500))),
  triage: Schema.Literals(["interesting", "uninteresting", "untriaged"]),
  source: Schema.Struct({
    commitSha: Schema.NullOr(CommitSha),
    snapshotId: Schema.NullOr(OpaqueId),
  }),
  cwe: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(100))),
  cvss: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 10 }))),
});
export type OpenKrittFinding = typeof OpenKrittFinding.Type;

/** The best rank first. Findings of the same root problem are in the list, with `canonical` false. */
export const OpenKrittFindingsResult = Schema.Struct({
  findings: Schema.Array(OpenKrittFinding).check(Schema.isMaxLength(OPEN_KRITT_MAX_FINDINGS)),
  /** Open Kritt did not answer, so these are the findings that this server saw before. */
  stale: Schema.Boolean,
  /** The scan ended before these were read, so nothing is missing. */
  complete: Schema.Boolean,
  /** The page of the scan in Open Kritt. */
  scanUrl: Schema.NullOr(TrimmedString.check(Schema.isMaxLength(8_192))),
  /** Threads that were started to fix a finding, newest first. */
  fixes: Schema.Array(Schema.Struct({ findingId: OpaqueId, threadId: ThreadId })),
});
export type OpenKrittFindingsResult = typeof OpenKrittFindingsResult.Type;

/** The server builds the evidence from its own copy of the finding, so a client cannot change it. */
export const OpenKrittRemediateInput = Schema.Struct({
  requestId: IntegrationRequestId,
  runId: IntegrationRunId,
  findingId: OpaqueId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
});
export type OpenKrittRemediateInput = typeof OpenKrittRemediateInput.Type;

export const OpenKrittRemediateResult = Schema.Struct({ threadId: ThreadId });
export type OpenKrittRemediateResult = typeof OpenKrittRemediateResult.Type;

/** `not-reproduced` is not `fixed`: a scan can miss what an earlier one found. */
export const OpenKrittConclusion = Schema.Literals([
  "still-present",
  "not-reproduced",
  "uncertain",
  "fixed",
]);
export type OpenKrittConclusion = typeof OpenKrittConclusion.Type;

export const OpenKrittComparisonReason = Schema.Literals([
  "scans-incomplete",
  "source-unknown",
  "configuration-changed",
  "nothing-to-compare",
  "nothing-found",
  "same-source",
]);
export type OpenKrittComparisonReason = typeof OpenKrittComparisonReason.Type;

const ComparedFindings = Schema.Array(
  Schema.Struct({
    findingId: OpaqueId,
    severity: OpenKrittSeverity,
    type: Name,
    path: FilePath,
    line: Line,
    summary: Description,
  }),
).check(Schema.isMaxLength(OPEN_KRITT_MAX_FINDINGS));

/** Compares a scan with the scan that it repeats. */
export const OpenKrittComparison = Schema.Struct({
  conclusion: OpenKrittConclusion,
  /** Why the scans do not prove more. */
  reason: Schema.NullOr(OpenKrittComparisonReason),
  sameSource: Schema.Boolean,
  sameConfiguration: Schema.Boolean,
  stillPresent: ComparedFindings,
  disappeared: ComparedFindings,
});
export type OpenKrittComparison = typeof OpenKrittComparison.Type;

const SnapshotCounts = {
  fileCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50_000 })),
  byteCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 536_870_912 })),
};
const ManifestDigest = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const SnapshotPaths = Schema.Array(FilePath).check(Schema.isMaxLength(50_000));

export const OpenKrittSnapshotPreview = Schema.Struct({
  manifestDigest: ManifestDigest,
  ...SnapshotCounts,
  includedPaths: SnapshotPaths,
  /** Files that look private, and links and special files. They are never copied. */
  excludedPaths: SnapshotPaths,
});
export type OpenKrittSnapshotPreview = typeof OpenKrittSnapshotPreview.Type;

export const OpenKrittCreateSnapshotInput = Schema.Struct({
  projectId: ProjectId,
  /** The digest of the list that the person confirmed. A changed project is refused. */
  manifestDigest: ManifestDigest,
});
export type OpenKrittCreateSnapshotInput = typeof OpenKrittCreateSnapshotInput.Type;

export const OpenKrittCreateSnapshotResult = Schema.Struct({ snapshotId: OpaqueId });
export type OpenKrittCreateSnapshotResult = typeof OpenKrittCreateSnapshotResult.Type;

export const OPEN_KRITT_WS_METHODS = {
  status: "integrations.openKritt.status",
  configure: "integrations.openKritt.configure",
  testConnection: "integrations.openKritt.testConnection",
  catalog: "integrations.openKritt.catalog",
  projectSource: "integrations.openKritt.projectSource",
  previewSnapshot: "integrations.openKritt.previewSnapshot",
  createSnapshot: "integrations.openKritt.createSnapshot",
  launch: "integrations.openKritt.launch",
  choosePolicy: "integrations.openKritt.choosePolicy",
  pause: "integrations.openKritt.pause",
  scans: "integrations.openKritt.scans",
  scan: "integrations.openKritt.scan",
  findings: "integrations.openKritt.findings",
  remediate: "integrations.openKritt.remediate",
  compare: "integrations.openKritt.compare",
} as const;

const error = Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]);
const None = Schema.Struct({});
const InProject = Schema.Struct({ projectId: ProjectId });

export const OpenKrittRpcGroup = RpcGroup.make(
  Rpc.make(OPEN_KRITT_WS_METHODS.status, { payload: None, success: OpenKrittStatus, error }),
  Rpc.make(OPEN_KRITT_WS_METHODS.configure, {
    payload: OpenKrittConfigureInput,
    success: OpenKrittStatus,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.testConnection, {
    payload: None,
    success: OpenKrittStatus,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.catalog, { payload: None, success: OpenKrittCatalog, error }),
  Rpc.make(OPEN_KRITT_WS_METHODS.projectSource, {
    payload: InProject,
    success: OpenKrittProjectSource,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.previewSnapshot, {
    payload: InProject,
    success: OpenKrittSnapshotPreview,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.createSnapshot, {
    payload: OpenKrittCreateSnapshotInput,
    success: OpenKrittCreateSnapshotResult,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.launch, {
    payload: OpenKrittLaunchInput,
    success: OpenKrittScan,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.choosePolicy, {
    payload: OpenKrittChoosePolicyInput,
    success: OpenKrittScan,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.pause, {
    payload: OpenKrittScanInput,
    success: IntegrationRunResult,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.scans, {
    payload: OpenKrittScansInput,
    success: OpenKrittScansResult,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.scan, {
    payload: OpenKrittScanInput,
    success: OpenKrittScan,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.findings, {
    payload: OpenKrittScanInput,
    success: OpenKrittFindingsResult,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.remediate, {
    payload: OpenKrittRemediateInput,
    success: OpenKrittRemediateResult,
    error,
  }),
  Rpc.make(OPEN_KRITT_WS_METHODS.compare, {
    payload: OpenKrittScanInput,
    success: OpenKrittComparison,
    error,
  }),
);

/** Requests a client polls or caches. */
export const OPEN_KRITT_QUERY_SCOPES = {
  [OPEN_KRITT_WS_METHODS.status]: AuthOrchestrationReadScope,
  /** Only useful to start a scan. */
  [OPEN_KRITT_WS_METHODS.catalog]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.projectSource]: AuthOrchestrationReadScope,
  [OPEN_KRITT_WS_METHODS.scans]: AuthOrchestrationReadScope,
  [OPEN_KRITT_WS_METHODS.scan]: AuthOrchestrationReadScope,
  [OPEN_KRITT_WS_METHODS.findings]: AuthOrchestrationReadScope,
  [OPEN_KRITT_WS_METHODS.compare]: AuthOrchestrationReadScope,
} as const;

/** Requests a person starts. The client checks these before it sends them. */
export const OPEN_KRITT_COMMAND_SCOPES = {
  [OPEN_KRITT_WS_METHODS.configure]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.testConnection]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.previewSnapshot]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.createSnapshot]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.launch]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.choosePolicy]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.pause]: AuthOrchestrationOperateScope,
  [OPEN_KRITT_WS_METHODS.remediate]: AuthOrchestrationOperateScope,
} as const;
