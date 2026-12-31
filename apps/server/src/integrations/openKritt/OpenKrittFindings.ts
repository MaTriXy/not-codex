import type { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type {
  OpenKrittComparison,
  OpenKrittFinding,
  OpenKrittFindingsResult,
  OpenKrittRemediateInput,
  OpenKrittRemediateResult,
} from "@notcodex/contracts/integrations/openKritt";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AgentRuns from "../AgentRuns.ts";
import { safeRunText } from "../runText.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { asRequestError, failWith } from "./errors.ts";
import { remediationPrompt } from "./evidence.ts";
import { scanPageUrl } from "./findings.ts";
import { compareFindings, sameConfiguration } from "./fingerprint.ts";
import * as OpenKrittClient from "./OpenKrittClient.ts";
import * as OpenKrittScans from "./OpenKrittScans.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import * as ProjectRepository from "./projectRepository.ts";

const MAX_RETRIES_BETWEEN = 20;

/** What the scans found, and what a person does with it. */
export class OpenKrittFindings extends Context.Service<
  OpenKrittFindings,
  {
    readonly list: (
      runId: string,
    ) => Effect.Effect<OpenKrittFindingsResult, IntegrationRequestError>;
    /** Compares a scan with the finished scan that it repeats. */
    readonly compare: (
      runId: string,
    ) => Effect.Effect<OpenKrittComparison, IntegrationRequestError>;
    /** Starts one agent, in its own worktree at the scanned commit. */
    readonly remediate: (
      input: OpenKrittRemediateInput,
    ) => Effect.Effect<OpenKrittRemediateResult, IntegrationRequestError>;
  }
>()("notcodex/integrations/openKritt/OpenKrittFindings") {}

const rankOf = (finding: OpenKrittFinding) => finding.rank ?? Number.MAX_SAFE_INTEGER;

const make = Effect.gen(function* () {
  const store = yield* OpenKrittStore.OpenKrittStore;
  const client = yield* OpenKrittClient.OpenKrittClient;
  const scans = yield* OpenKrittScans.OpenKrittScans;
  const agents = yield* AgentRuns.AgentRuns;
  const workspace = yield* WorkspaceReads.WorkspaceReads;
  const repository = yield* ProjectRepository.make;

  /** Asks Open Kritt when it can add something. Says if the stored findings are the newest. */
  const refresh = Effect.fnUntraced(function* (scan: OpenKrittStore.StoredScan) {
    const { scanId, requestId } = scan;
    if (scanId === null) return true;
    const connection = yield* client.connection;
    if (connection.settings.serverUrl !== scan.serverUrl) return false;
    if ((yield* client.scan(connection, { scanId, requestId })) === null) {
      return yield* failWith("not-found", "Open Kritt does not have this scan any more.");
    }
    yield* scans.refreshFindings(connection, scan);
    return true;
  });

  /** The findings of a scan that ended, or nothing when some can be missing. */
  const complete = Effect.fnUntraced(function* (runId: string) {
    const { run, scan } = yield* scans.read(runId);
    if (run.state !== "succeeded") return Option.none();
    if (!scan.findingsComplete) yield* refresh(scan).pipe(Effect.ignore);
    const latest = yield* scans.read(runId);
    const findings = yield* store.findings(runId);
    if (!latest.scan.findingsComplete || Option.isNone(findings)) return Option.none();
    return Option.some({
      scan: latest.scan,
      findings: findings.value.filter(({ canonical }) => canonical),
    });
  });

  return OpenKrittFindings.of({
    list: Effect.fn("OpenKrittFindings.list")(function* (runId) {
      const { scan } = yield* scans.read(runId);
      const refreshed = yield* Effect.result(refresh(scan));
      const stored = yield* store.findings(runId);
      const latest = yield* scans.read(runId);
      if (refreshed._tag === "Failure" && Option.isNone(stored)) return yield* refreshed.failure;
      const fresh = refreshed._tag === "Success" && refreshed.success;
      return {
        findings: Option.getOrElse(stored, () => []).toSorted((a, b) => rankOf(a) - rankOf(b)),
        stale: !fresh,
        complete: latest.scan.findingsComplete,
        scanUrl: scan.scanId === null ? null : scanPageUrl(scan.serverUrl, scan.scanId),
        fixes: yield* store.fixes(runId),
      };
    }, asRequestError),

    compare: Effect.fn("OpenKrittFindings.compare")(function* (runId) {
      const later = yield* scans.read(runId);
      // A scan that was tried again has the failed one as its parent.
      let parent = later.run;
      for (let step = 0; step < MAX_RETRIES_BETWEEN; step += 1) {
        if (parent.parentRunId === null) break;
        parent = (yield* scans.read(parent.parentRunId)).run;
        if (parent.state === "succeeded") break;
      }
      if (parent.id === runId || parent.state !== "succeeded") {
        return yield* failWith("not-allowed", "This scan does not repeat a finished scan.");
      }
      const [before, after] = yield* Effect.all([complete(parent.id), complete(runId)]);
      if (Option.isNone(before) || Option.isNone(after)) {
        return {
          conclusion: "uncertain" as const,
          reason: "scans-incomplete" as const,
          sameSource: false,
          sameConfiguration: false,
          stillPresent: [],
          disappeared: [],
        };
      }
      const settingsOf = ({ configuration, rankerDigest }: OpenKrittStore.StoredScan) => ({
        ...configuration,
        rankerDigest,
      });
      const same = {
        sameSource: before.value.scan.contentDigest === after.value.scan.contentDigest,
        sameConfiguration: sameConfiguration(
          settingsOf(before.value.scan),
          settingsOf(after.value.scan),
        ),
      };
      const result = compareFindings(before.value.findings, after.value.findings, same);
      const short = ({ id, severity, type, location, summary }: OpenKrittFinding) => ({
        findingId: id,
        severity,
        type,
        path: location.path,
        line: location.line,
        summary,
      });
      return {
        ...same,
        conclusion: result.conclusion,
        reason: result.reason,
        stillPresent: result.stillPresent.map(short),
        disappeared: result.disappeared.map(short),
      };
    }, asRequestError),

    remediate: Effect.fn("OpenKrittFindings.remediate")(function* (input) {
      const { runId, findingId, requestId } = input;
      const { scan } = yield* scans.read(runId);
      const finding = Option.getOrElse(yield* store.findings(runId), () => []).find(
        ({ id }) => id === findingId,
      );
      if (finding === undefined) {
        return yield* failWith("not-found", "This scan does not have the finding.");
      }
      const { commitSha, name } = scan.source;
      if (commitSha === null) {
        return yield* failWith(
          "not-allowed",
          "This scan looked at a snapshot, so there is no commit to start a fix from.",
        );
      }
      const project = yield* workspace.project(scan.projectId);
      if (Option.isNone(project)) {
        return yield* failWith("not-found", "The project does not exist on this server.");
      }
      const { workspaceRoot } = project.value;
      if (
        (yield* repository.repoFull(workspaceRoot)) !== name ||
        !(yield* repository.hasCommit(workspaceRoot, commitSha))
      ) {
        return yield* failWith(
          "not-allowed",
          "The project does not have the scanned commit any more.",
        );
      }
      const slug = (value: string) => value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const { threadId } = yield* agents
        .start({
          key: `kritt-${requestId}`,
          projectId: scan.projectId,
          title: safeRunText(`Fix ${finding.type} in ${finding.location.path}`, 200),
          prompt: remediationPrompt(finding, commitSha),
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          workspace: {
            type: "worktree",
            baseRef: commitSha,
            branch: `security/open-kritt-${slug(findingId).slice(0, 40)}-${slug(requestId).slice(0, 12)}`,
          },
        })
        .pipe(Effect.mapError((cause) => failWith("execution-failed", cause.message, cause)));
      yield* store.addFix({
        runId,
        findingId,
        threadId,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      });
      return { threadId };
    }, asRequestError),
  });
});

export const layer = Layer.effect(OpenKrittFindings, make);
