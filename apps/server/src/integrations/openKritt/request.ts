import type {
  OpenKrittFieldError,
  OpenKrittLaunchPolicy,
  OpenKrittScanConfiguration,
  OpenKrittScanStatus,
  OpenKrittSource,
} from "@notcodex/contracts/integrations/openKritt";

import {
  decodeOpenKrittErrorResponse,
  decodeOpenKrittScan,
  isOpenKrittRecord,
  type OpenKrittDecodedScan,
} from "./schemas.ts";

/** What Open Kritt said about a request to start a scan. */
export type LaunchAnswer =
  | { readonly resolution: "accepted"; readonly scan: OpenKrittDecodedScan }
  | { readonly resolution: "unknown" | "policy-required" }
  | {
      readonly resolution: "rejected";
      readonly fieldErrors: ReadonlyArray<OpenKrittFieldError>;
    };

/** The first harness that works with each provider, from `MODEL_PROVIDER_HARNESSES` upstream. */
const DEFAULT_HARNESS: Readonly<Record<string, string>> = {
  codex: "codex",
  claude: "claude-code",
  openrouter: "codex",
};

const required = <A>(value: A | undefined | "", what: string): A => {
  if (value === undefined || value === "") throw new Error(`A scan needs ${what}.`);
  return value;
};

/**
 * The body of `POST /api/scans`, as `validateScan` of Open Kritt 1.2.0 reads it. The selection is at
 * the top level. `configuration` is stored as it is, so our request id survives there, and a scan
 * whose answer got lost can be found again. Open Kritt does not use the id to refuse a second scan.
 */
export function launchRequestBody(input: {
  readonly requestId: string;
  readonly source: OpenKrittSource;
  readonly configuration: OpenKrittScanConfiguration;
  readonly rankerContent: string;
  readonly policy: OpenKrittLaunchPolicy | undefined;
}): Record<string, unknown> {
  const { configuration, source } = input;
  return {
    ...(source.kind === "remote"
      ? { repo_kind: "remote", repo_full: source.repoFull, commit_sha: source.commitSha }
      : { repo_kind: "local", repo_full: source.snapshotId }),
    workflowId: configuration.workflowId,
    postScriptId: required(configuration.postScriptIds[0], "a script"),
    agentSkillIds: configuration.agentSkillIds,
    model: configuration.modelId,
    model_provider: configuration.providerId,
    harness:
      configuration.harness ?? required(DEFAULT_HARNESS[configuration.providerId], "a harness"),
    thinking_effort: configuration.thinkingEffort,
    severity_ranker: required(input.rankerContent, "a severity ranker"),
    job_limit: configuration.jobLimit,
    ...(configuration.scope === undefined ? {} : { repo_scope: configuration.scope }),
    ...(configuration.extra === undefined ? {} : { extra: configuration.extra }),
    ...(input.policy === undefined ? {} : { launchPolicy: input.policy }),
    configuration: {
      post_script_ids: configuration.postScriptIds,
      agent_skill_ids: configuration.agentSkillIds,
      not_codex: { request_id: input.requestId },
    },
  };
}

/** Throws for an answer that does not say if a scan was started. */
export function classifyLaunchResponse(status: number, body: unknown): LaunchAnswer {
  if (status === 201) return { resolution: "accepted", scan: decodeOpenKrittScan(body) };
  const { code, fieldErrors } = decodeOpenKrittErrorResponse(body);
  if (status === 409 && code === "scan_launch_policy_required") {
    return { resolution: "policy-required" };
  }
  if (status === 422 && fieldErrors.length > 0) return { resolution: "rejected", fieldErrors };
  throw new Error(`Unexpected answer with status ${status}.`);
}

/** The request id that we put in a scan. */
export function requestMarker(configuration: unknown): string | null {
  if (!isOpenKrittRecord(configuration) || !isOpenKrittRecord(configuration.not_codex)) return null;
  const id = configuration.not_codex.request_id;
  return typeof id === "string" ? id : null;
}

export type ScanControl = "pause" | "stop" | "resume";

const CONTROL_STATUS = {
  pause: "paused",
  stop: "stopped",
  resume: "pending",
} as const satisfies Record<ScanControl, OpenKrittScanStatus>;
export const controlStatus = (action: ScanControl) => CONTROL_STATUS[action];

/** `USER_STATUS_TRANSITIONS` in `routes/scans.js` upstream. */
const TRANSITIONS: Readonly<Record<OpenKrittScanStatus, ReadonlyArray<ScanControl>>> = {
  queued: ["stop"],
  pending: ["stop"],
  prewarming_cache: ["pause", "stop"],
  running: ["pause", "stop"],
  rate_limited: ["stop"],
  paused: ["resume", "stop"],
  post_processing: ["pause", "stop"],
  completed: [],
  stopped: ["resume"],
  failed: ["resume"],
};
export const isControlAllowed = (action: ScanControl, status: OpenKrittScanStatus): boolean =>
  TRANSITIONS[status].includes(action);
