import type { ProjectId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type {
  OpenKrittChoosePolicyInput,
  OpenKrittLaunchInput,
  OpenKrittLaunchPolicy,
  OpenKrittLaunchResolution,
  OpenKrittScan,
  OpenKrittSettings,
} from "@notcodex/contracts/integrations/openKritt";
import {
  isFinishedIntegrationRun,
  type IntegrationRequestId,
  type IntegrationRun,
  type IntegrationRunEventKind,
  type IntegrationRunState,
} from "@notcodex/contracts/integrations/runs";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Struct from "effect/Struct";
import * as SqlClient from "effect/sql/SqlClient";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Only a digest of a short text.
import * as NodeCrypto from "node:crypto";

import { forkParked } from "../../serverActivation.ts";
import type { IntegrationConnector } from "../IntegrationConnector.ts";
import * as IntegrationRunStore from "../IntegrationRunStore.ts";
import { safeRunText } from "../runText.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { asRequestError, failWith } from "./errors.ts";
import { sameConfiguration } from "./fingerprint.ts";
import * as OpenKrittClient from "./OpenKrittClient.ts";
import * as OpenKrittSnapshots from "./OpenKrittSnapshots.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import * as ProjectRepository from "./projectRepository.ts";
import { isControlAllowed, type ScanControl } from "./request.ts";
import type { OpenKrittDecodedScan } from "./schemas.ts";
import { pollDelayMs, runStateOf } from "./status.ts";

const SOURCE = "open-kritt";
const ACTIVE: ReadonlyArray<IntegrationRunState> = ["queued", "running", "waiting"];
const POLLS_AT_ONCE = 4;
const SEARCHES_PER_LOOK = 4;
/** Open Kritt can be asked while it starts or restores its data, so one missing answer is no proof. */
const MISSING_LIMIT = 3;
/** Open Kritt stores a scan before it answers. A scan that is not there after this time never was. */
const LOST_AFTER_MS = 10 * 60_000;
const CONTACT_AGE_MS = 5 * 60_000;
const CLEAN_EVERY_MS = 10 * 60_000;

const WAITING = {
  policy: "Another scan is running. Choose if this one starts now or waits.",
  unknown:
    "The answer of Open Kritt got lost. This server looks for the scan, and does not start it again.",
  paused: "The scan is paused.",
  rateLimited: "The model provider limits the requests of Open Kritt. The scan continues later.",
} as const;

const SHOWN = [
  "runId",
  "projectId",
  "scanId",
  "resolution",
  "fieldErrors",
  "source",
  "configuration",
  "status",
  "progress",
  "findingCount",
  "duplicateCount",
] as const satisfies ReadonlyArray<keyof OpenKrittScan>;

const digestOf = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

interface Stored {
  readonly run: IntegrationRun;
  readonly scan: OpenKrittStore.StoredScan;
}

/** Starts scans, follows them until they end, and keeps their stored runs correct. */
export class OpenKrittScans extends Context.Service<
  OpenKrittScans,
  {
    /** Sending the same request again returns the scan that it started. */
    readonly launch: (
      input: OpenKrittLaunchInput,
    ) => Effect.Effect<OpenKrittScan, IntegrationRequestError>;
    readonly choosePolicy: (
      input: OpenKrittChoosePolicyInput,
    ) => Effect.Effect<OpenKrittScan, IntegrationRequestError>;
    readonly pause: (runId: string) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
    /** The newest scans of a project. */
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<OpenKrittScan>, IntegrationRequestError>;
    readonly get: (runId: string) => Effect.Effect<OpenKrittScan, IntegrationRequestError>;
    readonly read: (runId: string) => Effect.Effect<Stored, IntegrationRequestError>;
    /** Reads the findings of a scan from Open Kritt and stores them. */
    readonly refreshFindings: (
      connection: OpenKrittClient.OpenKrittConnection,
      scan: OpenKrittStore.StoredScan,
    ) => Effect.Effect<void, IntegrationRequestError>;
    /** Ends every scan that is still active, because its server is no longer used. */
    readonly abandon: Effect.Effect<void, IntegrationRequestError>;
    readonly hasActive: Effect.Effect<boolean, IntegrationRequestError>;
    /** Looks at Open Kritt now, and not after the usual time. */
    readonly wake: Effect.Effect<void>;
  } & Pick<IntegrationConnector, "detail" | "cancel" | "resume" | "retry" | "forget">
>()("notcodex/integrations/openKritt/OpenKrittScans") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* OpenKrittStore.OpenKrittStore;
  const runs = yield* IntegrationRunStore.IntegrationRunStore;
  const client = yield* OpenKrittClient.OpenKrittClient;
  const snapshots = yield* OpenKrittSnapshots.OpenKrittSnapshots;
  const workspace = yield* WorkspaceReads.WorkspaceReads;
  const repository = yield* ProjectRepository.make;
  const wakeups = yield* Queue.sliding<void>(1);
  /** Runs whose request to Open Kritt is on its way. Nobody else may decide about them. */
  const sending = new Set<string>();
  const missing = new Map<string, number>();

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const read = Effect.fn("OpenKrittScans.read")(function* (runId: string) {
    const run = yield* runs.get(runId);
    const scan = yield* store.scan(runId);
    if (Option.isNone(run) || Option.isNone(scan)) {
      return yield* failWith(
        "not-found",
        "This scan does not exist. Scans are deleted after 90 days.",
      );
    }
    return { run: run.value, scan: scan.value };
  }, asRequestError);

  const view = (settings: OpenKrittSettings, { run, scan }: Stored): OpenKrittScan => {
    const otherServer = scan.serverUrl !== settings.serverUrl;
    return {
      ...Struct.pick(scan, SHOWN),
      state: run.state,
      parentRunId: run.parentRunId,
      canPause:
        !otherServer &&
        settings.enabled &&
        scan.scanId !== null &&
        scan.status !== null &&
        !isFinishedIntegrationRun(run) &&
        isControlAllowed("pause", scan.status),
      otherServer,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    };
  };
  const get = Effect.fn("OpenKrittScans.get")(function* (runId: string) {
    return view(yield* store.settings, yield* read(runId));
  }, asRequestError);

  /** Changes a stored scan and its run together. A finished run never changes. */
  const change = Effect.fnUntraced(
    function* (
      runId: string,
      next: (stored: Stored) => {
        readonly scan?: Partial<OpenKrittStore.StoredScan>;
        readonly state?: IntegrationRunState;
        readonly run?: Partial<IntegrationRun>;
      },
    ) {
      const stored = yield* read(runId);
      if (isFinishedIntegrationRun(stored.run)) return stored;
      const {
        state = stored.run.state,
        run: runChanges = {},
        scan: scanChanges = {},
      } = next(stored);
      const scan = { ...stored.scan, ...scanChanges };
      if (!sameConfiguration(scan, stored.scan)) yield* store.saveScan(scan);
      const waitingFor = runChanges.waitingFor ?? null;
      if (state === stored.run.state && waitingFor === stored.run.waitingFor) {
        return { run: stored.run, scan };
      }
      const at = yield* now;
      const kind: IntegrationRunEventKind =
        state === "running"
          ? stored.run.startedAt === null
            ? "started"
            : "resumed"
          : state === "queued" && stored.run.state === "waiting"
            ? "resumed"
            : state;
      const run = IntegrationRunStore.advanceRun(stored.run, kind, state, at, {
        startedAt: stored.run.startedAt ?? (state === "running" ? at : null),
        ...runChanges,
        waitingFor,
      });
      yield* runs.update(run, [stored.run.state]);
      return { run, scan };
    },
    sql.withTransaction,
    asRequestError,
  );

  /** Stores what Open Kritt says about a scan. */
  const observe = (
    runId: string,
    remote: OpenKrittDecodedScan,
    resolution?: OpenKrittLaunchResolution,
  ) =>
    change(runId, ({ scan }) => {
      const { status, progress, findingCount, duplicateCount } = remote;
      const changes = {
        scanId: remote.id,
        resolution: resolution ?? scan.resolution,
        status,
        progress,
        findingCount,
        duplicateCount,
      };
      const state = runStateOf(status);
      switch (state) {
        case "waiting":
          return {
            scan: changes,
            state,
            run: { waitingFor: status === "paused" ? WAITING.paused : WAITING.rateLimited },
          };
        case "succeeded":
          return {
            scan: changes,
            state,
            run: { output: `Findings: ${findingCount ?? 0}. Duplicates: ${duplicateCount ?? 0}.` },
          };
        case "failed":
          return {
            scan: changes,
            state,
            run: { failure: "Open Kritt says that the scan failed." },
          };
        default:
          return { scan: changes, state };
      }
    });
  const waitUnknown = (runId: string) =>
    change(runId, () => ({
      scan: { resolution: "unknown" },
      state: "waiting",
      run: { waitingFor: WAITING.unknown },
    }));
  const endRun = (runId: string, state: "failed" | "cancelled", failure: string) =>
    change(runId, () => ({ state, run: { failure } }));

  /** Sends the scan once. Its run is stored before this, so a lost answer can be repaired. */
  const send = Effect.fn("OpenKrittScans.send")(function* (
    { run, scan }: Stored,
    connection: OpenKrittClient.OpenKrittConnection,
    rankerContent: string,
    policy: OpenKrittLaunchPolicy | undefined,
  ) {
    const { source } = scan;
    const answer = yield* client
      .launch(connection, {
        requestId: scan.requestId,
        source:
          source.kind === "remote" && source.commitSha !== null
            ? { kind: "remote", repoFull: source.name, commitSha: source.commitSha }
            : { kind: "local", snapshotId: source.name },
        configuration: scan.configuration,
        rankerContent,
        policy,
      })
      .pipe(
        Effect.catch((error) =>
          Effect.succeed({ resolution: "not-sent", reason: error.reason } as const),
        ),
      );
    switch (answer.resolution) {
      case "accepted":
        return yield* observe(run.id, answer.scan, "accepted");
      case "unknown":
        return yield* waitUnknown(run.id);
      case "policy-required":
        return yield* change(run.id, () => ({
          scan: { resolution: "policy-required" },
          state: "waiting",
          run: { waitingFor: WAITING.policy },
        }));
      case "rejected":
        return yield* change(run.id, () => ({
          scan: { resolution: "rejected", fieldErrors: answer.fieldErrors },
          state: "failed",
          run: { failure: "Open Kritt did not accept the settings of this scan." },
        }));
      case "not-sent":
        return yield* change(run.id, () => ({
          scan: { resolution: "rejected" },
          state: "failed",
          run: { failure: answer.reason },
        }));
    }
  });
  const whileSending = <A, E, R>(runId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      sending.add(runId);
      return effect;
    }).pipe(
      Effect.ensuring(Effect.sync(() => sending.delete(runId))),
      // A closed browser must not cut a request that Open Kritt may have read already.
      Effect.uninterruptible,
    );

  const rankerText = Effect.fnUntraced(function* (
    connection: OpenKrittClient.OpenKrittConnection,
    rankerId: string,
  ) {
    const { severityRankers } = yield* client.catalog(connection);
    const ranker = severityRankers.find(({ id }) => id === rankerId);
    return ranker === undefined
      ? yield* failWith("invalid-config", "Open Kritt does not have this severity ranker any more.")
      : ranker.content;
  });

  const launchAs = Effect.fnUntraced(
    function* (input: OpenKrittLaunchInput, parent: IntegrationRun | null, attempt: number) {
      const id = `open-kritt-${input.requestId}`;
      const { source, configuration, projectId } = input;
      const name = source.kind === "remote" ? source.repoFull : source.snapshotId;
      const commitSha = source.kind === "remote" ? source.commitSha : null;
      if (Option.isSome(yield* runs.get(id))) {
        const stored = yield* read(id);
        const same =
          stored.run.projectId === projectId &&
          stored.run.parentRunId === (parent?.id ?? null) &&
          stored.scan.source.name === name &&
          stored.scan.source.commitSha === commitSha &&
          sameConfiguration(stored.scan.configuration, configuration);
        return same
          ? stored
          : yield* failWith("invalid-config", "This request id belongs to another scan.");
      }

      const connection = yield* client.connection;
      const project = yield* workspace.project(projectId);
      if (Option.isNone(project)) {
        return yield* failWith("not-found", "The project does not exist on this server.");
      }
      const { workspaceRoot } = project.value;
      let contentDigest: string;
      if (source.kind === "remote") {
        if ((yield* repository.repoFull(workspaceRoot)) !== source.repoFull) {
          return yield* failWith(
            "not-allowed",
            "The project does not have this GitHub repository.",
          );
        }
        if (!(yield* repository.hasCommit(workspaceRoot, source.commitSha))) {
          return yield* failWith("not-allowed", "The project does not have this commit.");
        }
        contentDigest = source.commitSha;
      } else {
        const snapshot = (yield* store.snapshots).find(
          ({ snapshotId }) => snapshotId === source.snapshotId,
        );
        if (snapshot === undefined || snapshot.projectId !== projectId || snapshot.runId !== null) {
          return yield* failWith("not-allowed", "This snapshot is gone or in use. Make a new one.");
        }
        contentDigest = snapshot.manifestDigest;
      }
      const ranker = yield* rankerText(connection, configuration.severityRankerId);

      const createdAt = yield* now;
      const run: IntegrationRun = {
        id,
        source: SOURCE,
        title: safeRunText(
          `Security scan of ${source.kind === "remote" ? source.repoFull : project.value.title}`,
          500,
        ),
        state: "queued",
        projectId,
        parentRunId: parent?.id ?? null,
        attempt,
        threadIds: [],
        output: null,
        failure: null,
        waitingFor: null,
        verification: null,
        timeline: [{ kind: "queued", occurredAt: createdAt }],
        createdAt,
        startedAt: null,
        completedAt: null,
        updatedAt: createdAt,
      };
      const scan: OpenKrittStore.StoredScan = {
        runId: id,
        projectId,
        scanId: null,
        resolution: "unknown",
        fieldErrors: [],
        source: { kind: source.kind, name, commitSha },
        configuration,
        status: null,
        progress: null,
        findingCount: null,
        duplicateCount: null,
        requestId: input.requestId,
        serverUrl: connection.settings.serverUrl,
        rankerDigest: digestOf(ranker),
        contentDigest,
        findingsComplete: false,
      };
      return yield* whileSending(
        id,
        Effect.gen(function* () {
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* runs.insert(run);
              yield* store.saveScan(scan);
              if (source.kind === "local") yield* store.attachSnapshot(source.snapshotId, id);
            }),
          );
          return yield* send({ run, scan }, connection, ranker, undefined);
        }),
      ).pipe(Effect.ensuring(Queue.offer(wakeups, undefined)));
    },
    (effect) => store.exclusive(effect),
    asRequestError,
  );

  const launch = Effect.fn("OpenKrittScans.launch")(function* (input: OpenKrittLaunchInput) {
    let parent: IntegrationRun | null = null;
    if (input.rescanOf !== undefined) {
      const prior = yield* read(input.rescanOf);
      const { source } = prior.scan;
      if (prior.run.state !== "succeeded" || prior.run.projectId !== input.projectId) {
        return yield* failWith(
          "not-allowed",
          "Only a finished scan of this project can be repeated.",
        );
      }
      if (
        input.source.kind === "remote" &&
        source.kind === "remote" &&
        (source.name !== input.source.repoFull || source.commitSha === input.source.commitSha)
      ) {
        return yield* failWith(
          "not-allowed",
          "The project is still at the commit that was scanned. Commit and push the fix first.",
        );
      }
      parent = prior.run;
    }
    return view(yield* store.settings, yield* launchAs(input, parent, 1));
  }, asRequestError);

  /** The connection, when the scan is on the server that is set now. */
  const connectionOf = Effect.fnUntraced(function* (scan: OpenKrittStore.StoredScan) {
    const connection = yield* client.connection;
    if (connection.settings.serverUrl !== scan.serverUrl) {
      return yield* failWith("not-allowed", "This scan is on another Open Kritt server.");
    }
    return connection;
  });

  const sendAgain = Effect.fnUntraced(function* (
    { run, scan }: Stored,
    connection: OpenKrittClient.OpenKrittConnection,
    policy: OpenKrittLaunchPolicy,
  ) {
    const ranker = yield* rankerText(connection, scan.configuration.severityRankerId);
    return yield* whileSending(
      run.id,
      change(run.id, () => ({
        scan: { resolution: "unknown", rankerDigest: digestOf(ranker) },
        state: "queued",
      })).pipe(Effect.flatMap((next) => send(next, connection, ranker, policy))),
    );
  });

  const choosePolicy = Effect.fn("OpenKrittScans.choosePolicy")(
    function* ({ runId, policy }: OpenKrittChoosePolicyInput) {
      const stored = yield* read(runId);
      if (stored.scan.resolution !== "policy-required" || isFinishedIntegrationRun(stored.run)) {
        return yield* failWith("not-allowed", "This scan does not wait for a choice.");
      }
      const connection = yield* connectionOf(stored.scan);
      // Someone can have started this scan in the meantime, from a second window or a copied request.
      const found = yield* client.findLaunched(connection, stored.scan.requestId);
      if (found.scan === null && !found.searchedAll) {
        return yield* failWith(
          "not-allowed",
          "Open Kritt has too many scans to check if this one was started. Cancel it and start a new one.",
        );
      }
      const settled =
        found.scan === null
          ? yield* sendAgain(stored, connection, policy)
          : yield* observe(runId, found.scan, "reconciled");
      yield* Queue.offer(wakeups, undefined);
      return view(connection.settings, settled);
    },
    (effect) => store.exclusive(effect),
    asRequestError,
  );

  const control = Effect.fnUntraced(function* (runId: string, action: ScanControl) {
    const { run, scan } = yield* read(runId);
    if (isFinishedIntegrationRun(run)) return run;
    if (scan.scanId === null) {
      return yield* failWith("not-allowed", "Open Kritt did not confirm this scan yet.");
    }
    const connection = yield* connectionOf(scan);
    const remote = yield* client.control(
      connection,
      { scanId: scan.scanId, requestId: scan.requestId },
      action,
    );
    const changed = yield* observe(runId, remote);
    yield* Queue.offer(wakeups, undefined);
    return changed.run;
  }, asRequestError);

  /** For a scan that Open Kritt did not confirm. It is looked for, so that it does not cost money. */
  const cancelUnconfirmed = Effect.fnUntraced(
    function* (runId: string) {
      const { run, scan } = yield* read(runId);
      if (isFinishedIntegrationRun(run)) return run;
      if (scan.scanId !== null) return null;
      if (scan.resolution === "policy-required") {
        return (yield* change(runId, () => ({ state: "cancelled" }))).run;
      }
      const found = yield* connectionOf(scan).pipe(
        Effect.flatMap((connection) => client.findLaunched(connection, scan.requestId)),
        Effect.orElseSucceed(() => ({ scan: null, searchedAll: false })),
      );
      if (found.scan === null) {
        return (yield* endRun(
          runId,
          "cancelled",
          "Open Kritt did not confirm this scan. If it is there, stop it in Open Kritt.",
        )).run;
      }
      yield* observe(runId, found.scan, "reconciled");
      return null;
    },
    (effect) => store.exclusive(effect),
    asRequestError,
  );

  const refreshFindings = Effect.fn("OpenKrittScans.refreshFindings")(function* (
    connection: OpenKrittClient.OpenKrittConnection,
    scan: OpenKrittStore.StoredScan,
  ) {
    if (scan.scanId === null) return;
    const findings = yield* client.findings(connection, scan.scanId, {
      commitSha: scan.source.commitSha,
      snapshotId: scan.source.kind === "local" ? scan.source.name : null,
    });
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // The scan ended before this request, so nothing can be added to these findings.
        const latest = yield* store.scan(scan.runId);
        if (Option.isNone(latest)) return;
        yield* store.saveFindings(scan.runId, findings);
        if (scan.status === "completed" && !latest.value.findingsComplete) {
          yield* store.saveScan({ ...latest.value, findingsComplete: true });
        }
      }),
    );
  }, asRequestError);

  const look = Effect.fn("OpenKrittScans.look")(function* (
    connection: OpenKrittClient.OpenKrittConnection,
    runId: string,
    ref: { readonly scanId: string; readonly requestId: string },
  ) {
    const remote = yield* client.scan(connection, ref);
    if (remote === null) {
      const count = (missing.get(runId) ?? 0) + 1;
      missing.set(runId, count);
      if (count < MISSING_LIMIT) return;
      missing.delete(runId);
      yield* endRun(runId, "failed", "Open Kritt does not have this scan any more.");
      return;
    }
    missing.delete(runId);
    const { run, scan } = yield* observe(runId, remote);
    if (run.state === "succeeded") {
      yield* refreshFindings(connection, scan).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not store the findings of a scan", { runId, cause }),
        ),
      );
    }
  });

  const search = Effect.fn("OpenKrittScans.search")(function* (
    connection: OpenKrittClient.OpenKrittConnection,
    run: IntegrationRun,
    requestId: string,
  ) {
    const found = yield* client.findLaunched(connection, requestId);
    if (sending.has(run.id)) return;
    if (found.scan !== null) yield* observe(run.id, found.scan, "reconciled");
    else if (
      found.searchedAll &&
      (yield* Clock.currentTimeMillis) - Date.parse(run.updatedAt) > LOST_AFTER_MS
    ) {
      yield* endRun(run.id, "failed", "Open Kritt never got this scan. You can start it again.");
    } else yield* waitUnknown(run.id);
  });

  const activeScans = Effect.gen(function* () {
    const active = yield* runs.listByState({ source: SOURCE, states: ACTIVE });
    const scans = new Map(
      (yield* store.scans(active.map(({ id }) => id))).map((scan) => [scan.runId, scan]),
    );
    return active.flatMap((run) => {
      const scan = scans.get(run.id);
      return scan === undefined ? [] : [{ run, scan }];
    });
  });

  /** One look at every active scan. */
  const pollOnce = Effect.gen(function* () {
    const connection = yield* client.connection;
    // Without an active scan nothing else asks Open Kritt, and the settings would show an old state.
    const { health, lastContactAt } = yield* client.contact;
    const age = (yield* Clock.currentTimeMillis) - Date.parse(lastContactAt ?? "");
    if (health !== "healthy" || age > CONTACT_AGE_MS) yield* client.checkHealth(connection);
    const active = (yield* activeScans).filter(
      ({ run, scan }) => !sending.has(run.id) && scan.serverUrl === connection.settings.serverUrl,
    );
    const work = [
      ...active.flatMap(({ run, scan }) =>
        scan.scanId === null
          ? []
          : [look(connection, run.id, { scanId: scan.scanId, requestId: scan.requestId })],
      ),
      ...active
        .filter(({ scan }) => scan.scanId === null && scan.resolution === "unknown")
        .slice(0, SEARCHES_PER_LOOK)
        .map(({ run, scan }) => search(connection, run, scan.requestId)),
    ];
    // One scan that fails must not stop the others.
    const results = yield* Effect.forEach(work, Effect.exit, { concurrency: POLLS_AT_ONCE });
    for (const result of results) yield* result;
  });

  const poller = Effect.gen(function* () {
    let failures = 0;
    let cleanAt = 0;
    while (true) {
      const settings = yield* store.settings.pipe(Effect.option);
      const enabled = Option.exists(settings, (value) => value.enabled);
      if (enabled) {
        const failed = yield* pollOnce.pipe(
          Effect.as(false),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not look at the scans of Open Kritt", { cause }).pipe(
              Effect.as(true),
            ),
          ),
        );
        failures = failed ? failures + 1 : 0;
      }
      const at = yield* Clock.currentTimeMillis;
      if (at >= cleanAt) {
        cleanAt = at + CLEAN_EVERY_MS;
        yield* snapshots.clean.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not delete old snapshots for Open Kritt", { cause }),
          ),
        );
      }
      const interval = Option.match(settings, {
        onNone: () => 60_000,
        onSome: (value) => value.pollIntervalSeconds * 1_000,
      });
      const delay = enabled ? pollDelayMs(failures, interval) : CLEAN_EVERY_MS;
      const woken = yield* Queue.take(wakeups).pipe(Effect.timeoutOption(Duration.millis(delay)));
      if (Option.isSome(woken)) failures = 0;
    }
  });
  yield* forkParked(poller);

  return OpenKrittScans.of({
    launch,
    choosePolicy,
    get,
    read,
    refreshFindings,
    list: Effect.fn("OpenKrittScans.list")(function* (projectId) {
      const page = yield* runs.list({ source: SOURCE, projectId, limit: 100 });
      const settings = yield* store.settings;
      const scans = new Map(
        (yield* store.scans(page.runs.map(({ id }) => id))).map((scan) => [scan.runId, scan]),
      );
      return page.runs.flatMap((run) => {
        const scan = scans.get(run.id);
        return scan === undefined ? [] : [view(settings, { run, scan })];
      });
    }, asRequestError),
    hasActive: runs.listByState({ source: SOURCE, states: ACTIVE, limit: 1 }).pipe(
      Effect.map((active) => active.length > 0),
      asRequestError,
    ),
    abandon: Effect.gen(function* () {
      for (const run of yield* runs.listByState({ source: SOURCE, states: ACTIVE })) {
        yield* endRun(
          run.id,
          "failed",
          "The address of Open Kritt changed. This scan can still run on the old server.",
        );
      }
    }).pipe(asRequestError),
    wake: Queue.offer(wakeups, undefined).pipe(Effect.asVoid),
    pause: Effect.fn("OpenKrittScans.pause")((runId) => control(runId, "pause")),
    cancel: Effect.fn("OpenKrittScans.cancel")(function* (run) {
      return (yield* cancelUnconfirmed(run.id)) ?? (yield* control(run.id, "stop"));
    }),
    resume: Effect.fn("OpenKrittScans.resume")(function* (run) {
      if ((yield* read(run.id)).scan.status !== "paused") {
        return yield* failWith("not-allowed", "Only a paused scan can continue.");
      }
      return yield* control(run.id, "resume");
    }),
    retry: Effect.fn("OpenKrittScans.retry")(function* (
      run: IntegrationRun,
      requestId: IntegrationRequestId,
    ) {
      const { scan } = yield* read(run.id);
      const { commitSha, name } = scan.source;
      if (run.state !== "failed" && run.state !== "cancelled") {
        return yield* failWith(
          "not-allowed",
          "Only a failed or cancelled scan can be tried again.",
        );
      }
      if (commitSha === null) {
        return yield* failWith(
          "not-allowed",
          "The snapshot of this scan is gone. Start a new scan.",
        );
      }
      const launched = yield* launchAs(
        {
          requestId,
          projectId: scan.projectId,
          source: { kind: "remote", repoFull: name, commitSha },
          configuration: scan.configuration,
        },
        run,
        run.attempt + 1,
      );
      return launched.run;
    }),
    detail: Effect.fn("OpenKrittScans.detail")(function* (run) {
      const { scan } = yield* read(run.id);
      const operations = isFinishedIntegrationRun(run)
        ? run.state !== "succeeded" && scan.source.kind === "remote"
          ? (["retry"] as const)
          : []
        : scan.status === "paused"
          ? (["cancel", "resume"] as const)
          : (["cancel"] as const);
      return { live: null, operations };
    }),
    forget: Effect.fn("OpenKrittScans.forget")((old) =>
      store
        .forget(old.map(({ id }) => id))
        .pipe(Effect.catch((cause) => Effect.logWarning("Could not delete old scans", { cause }))),
    ),
  });
});

export const layer = Layer.effect(OpenKrittScans, make);
