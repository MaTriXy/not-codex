import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type {
  OpenKrittConfigureInput,
  OpenKrittLaunchInput,
  OpenKrittScan,
} from "@notcodex/contracts/integrations/openKritt";
import { Project } from "@notcodex/contracts/project";
import { ProviderInstanceId } from "@notcodex/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as AgentRuns from "../AgentRuns.ts";
import * as IntegrationRunStore from "../IntegrationRunStore.ts";
import * as IntegrationSecrets from "../IntegrationSecrets.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import * as integration from "./integration.ts";
import * as OpenKrittConfiguration from "./OpenKrittConfiguration.ts";
import * as OpenKrittFindings from "./OpenKrittFindings.ts";
import * as OpenKrittScans from "./OpenKrittScans.ts";
import * as OpenKrittSnapshots from "./OpenKrittSnapshots.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import { type FakeOpenKritt, serveFakeOpenKritt } from "./testing/fakeServer.ts";

const projectId = ProjectId.make("project-1");
const decodeProject = Schema.decodeEffect(Project);
const REPOSITORY = "Kritt-ai/example";

/** Tells a test that something was stored. */
class Changes extends Context.Service<Changes, PubSub.PubSub<void>>()(
  "notcodex/integrations/openKritt/OpenKritt.test/Changes",
) {}
const layerRuns = Layer.effect(
  IntegrationRunStore.IntegrationRunStore,
  Effect.gen(function* () {
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    const changes = yield* Changes;
    return IntegrationRunStore.IntegrationRunStore.of({
      ...store,
      update: (run, from) =>
        store.update(run, from).pipe(Effect.tap(() => PubSub.publish(changes, undefined))),
    });
  }),
).pipe(
  Layer.provide(IntegrationRunStore.layer),
  Layer.provideMerge(Layer.effect(Changes, PubSub.unbounded<void>())),
);

/** What stays when a server stops, and the Git repository of the project. */
const layerDisk = Layer.mergeAll(
  Sqlite.layerMemory,
  ServerSecretStore.layer,
  GitVcsDriver.layer,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "notcodex-open-kritt-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "notcodex-open-kritt-project-" });
  const cwd = path.join(directory, "project");
  yield* fs.makeDirectory(cwd);
  const run = (...args: ReadonlyArray<string>) =>
    git.execute({ operation: "test", cwd, args }).pipe(Effect.map(({ stdout }) => stdout.trim()));
  const commit = Effect.fnUntraced(function* (text: string) {
    yield* fs.writeFileString(path.join(cwd, "example.js"), text);
    yield* run("add", "example.js");
    yield* run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "-m",
      text,
    );
    return yield* run("rev-parse", "HEAD");
  });
  yield* run("init", "--quiet");
  yield* run("remote", "add", "origin", `https://github.com/${REPOSITORY}.git`);
  const sha = yield* commit("exec(input)");
  const started: Array<AgentRuns.AgentRunRequest> = [];
  const project = yield* decodeProject({
    id: projectId,
    title: "Example",
    workspaceRoot: cwd,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "1970-01-01T00:00:00.000Z",
    updatedAt: "1970-01-01T00:00:00.000Z",
    deletedAt: null,
  });
  const layerApp = Layer.merge(
    Layer.succeed(
      WorkspaceReads.WorkspaceReads,
      WorkspaceReads.WorkspaceReads.of({
        project: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
        projects: Effect.succeed([project]),
        thread: () => Effect.succeedNone,
        threads: () => Effect.succeed([]),
      }),
    ),
    // oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- Only what is sent to the agent is under test.
    Layer.mock(AgentRuns.AgentRuns, {
      start: (request) =>
        Effect.sync(() => {
          started.push(request);
          return {
            projectId,
            threadId: ThreadId.make(`thread-${request.key}`),
            runId: RunId.make(`run-${request.key}`),
          };
        }),
    }),
  );
  /** Runs `use` on a server that stops after it. */
  const onServer = <A, E, R>(use: Effect.Effect<A, E, R>) =>
    use.pipe(
      Effect.provide(
        integration.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(layerRuns, IntegrationSecrets.layer, layerApp)),
        ),
        { local: true },
      ),
    );
  return {
    fs,
    path,
    cwd,
    sha,
    commit,
    started,
    onServer,
    snapshotRoot: path.join(directory, "snapshots"),
    kritt: yield* serveFakeOpenKritt(),
  };
});

const connect = (
  kritt: { readonly url: string },
  changes: OpenKrittConfigureInput["settings"] = {},
) =>
  OpenKrittConfiguration.OpenKrittConfiguration.pipe(
    Effect.flatMap(({ configure }) =>
      configure({ settings: { enabled: true, serverUrl: kritt.url, ...changes } }),
    ),
  );
const input = (
  commitSha: string,
  changes: Partial<OpenKrittLaunchInput> = {},
): OpenKrittLaunchInput => ({
  requestId: "request-1",
  projectId,
  source: { kind: "remote", repoFull: REPOSITORY, commitSha },
  configuration: {
    workflowId: "2",
    postScriptIds: ["6"],
    agentSkillIds: [],
    severityRankerId: "1",
    providerId: "openrouter",
    modelId: "vendor/model-1",
    thinkingEffort: "medium",
    jobLimit: 2,
  },
  ...changes,
});
/** Makes the server look at Open Kritt until the scan is as expected. */
const until = Effect.fnUntraced(function* (
  runId: string,
  expected: (scan: OpenKrittScan) => boolean,
) {
  const scans = yield* OpenKrittScans.OpenKrittScans;
  const changes = yield* PubSub.subscribe(yield* Changes);
  while (true) {
    const scan = yield* scans.get(runId);
    if (expected(scan)) return scan;
    yield* scans.wake;
    yield* PubSub.take(changes);
  }
}, Effect.scoped);
/** The scan is still active after two looks, and fails at the third. */
const missThreeTimes = Effect.fnUntraced(function* (
  kritt: FakeOpenKritt,
  runId: string,
  path: string,
) {
  const scans = yield* OpenKrittScans.OpenKrittScans;
  const looks = yield* Queue.unbounded<string>();
  kritt.onRequest = (request) => void Queue.offerUnsafe(looks, request.path);
  for (const look of [1, 2, 3]) {
    yield* scans.wake;
    assert.strictEqual(yield* Queue.take(looks), path);
    if (look < 3) assert.notStrictEqual((yield* scans.get(runId)).state, "failed");
  }
  return yield* until(runId, ({ state }) => state === "failed");
});
const launchBodies = (kritt: FakeOpenKritt) => kritt.sent("POST").map(({ body }) => body);
const test = <E>(
  name: string,
  body: Effect.Effect<void, E, Effect.Services<typeof setup> | Layer.Success<typeof layerDisk>>,
) => it.effect(name, () => body.pipe(Effect.scoped, Effect.provide(layerDisk)));

test(
  "scans a commit, shows what it found, starts a fix, and proves the fix with a second scan",
  Effect.gen(function* () {
    const { kritt, sha, commit, started, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const findings = yield* OpenKrittFindings.OpenKrittFindings;
        assert.strictEqual((yield* connect(kritt)).health, "healthy");

        const queued = yield* scans.launch(input(sha));
        assert.deepStrictEqual(
          [queued.state, queued.resolution, queued.status, queued.scanId],
          ["queued", "accepted", "queued", "100"],
        );
        const [body] = launchBodies(kritt);
        assert.deepInclude(body, {
          repo_kind: "remote",
          repo_full: REPOSITORY,
          commit_sha: sha,
          model: "vendor/model-1",
          configuration: {
            post_script_ids: ["6"],
            agent_skill_ids: [],
            not_codex: { request_id: "request-1" },
          },
        });
        assert.match(String(body?.severity_ranker), /^Rank only findings/);

        kritt.update("100", { status: "running", progress: "42%" });
        const running = yield* until(queued.runId, ({ state }) => state === "running");
        assert.deepStrictEqual([running.progress, running.canPause], [42, true]);

        kritt.complete("100", [
          { file_path: "example.js", summary: "First." },
          { file_path: "other.js", summary: "Second." },
        ]);
        const done = yield* until(queued.runId, ({ state }) => state === "succeeded");
        assert.strictEqual(done.findingCount, 2);
        const listed = yield* findings.list(done.runId);
        assert.deepStrictEqual(
          listed.findings.map(({ id, summary, severity, source }) => [
            id,
            summary,
            severity,
            source.commitSha,
          ]),
          [
            ["1001", "First.", "high", sha],
            ["1002", "Second.", "high", sha],
          ],
        );
        assert.deepStrictEqual(
          [listed.stale, listed.complete, listed.scanUrl],
          [false, true, `${kritt.url}/scans/100`],
        );

        const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
        const { threadId } = yield* findings.remediate({
          requestId: "fix-1",
          runId: done.runId,
          findingId: "1001",
          modelSelection,
          runtimeMode: "approval-required",
        });
        assert.deepInclude(started[0], {
          key: "kritt-fix-1",
          runtimeMode: "approval-required",
          workspace: {
            type: "worktree",
            baseRef: sha,
            branch: "security/open-kritt-1001-fix-1",
          },
        });
        assert.include(started[0]?.prompt, "First.");
        assert.deepStrictEqual((yield* findings.list(done.runId)).fixes, [
          { findingId: "1001", threadId },
        ]);

        const same = yield* Effect.flip(
          scans.launch(input(sha, { requestId: "request-2", rescanOf: done.runId })),
        );
        assert.match(same.reason, /still at the commit/);
        const fixed = yield* commit("execFile(input)");
        const again = yield* scans.launch(
          input(fixed, { requestId: "request-2", rescanOf: done.runId }),
        );
        assert.deepInclude(yield* findings.compare(again.runId), {
          conclusion: "uncertain",
          reason: "scans-incomplete",
        });
        kritt.complete("101", [{ file_path: "other.js", summary: "Still here." }]);
        yield* until(again.runId, ({ state }) => state === "succeeded");
        const partly = yield* findings.compare(again.runId);
        assert.deepStrictEqual(
          [partly.conclusion, partly.stillPresent[0]?.path, partly.disappeared[0]?.path],
          ["still-present", "other.js", "example.js"],
        );

        const last = yield* scans.launch(
          input(yield* commit("safe()"), { requestId: "request-3", rescanOf: done.runId }),
        );
        kritt.complete("102", [{ file_path: "new.js", summary: "Another problem." }]);
        yield* until(last.runId, ({ state }) => state === "succeeded");
        const proven = yield* findings.compare(last.runId);
        assert.deepStrictEqual(
          [proven.conclusion, proven.reason, proven.disappeared.length],
          ["fixed", null, 2],
        );
      }),
    );
  }),
);

test(
  "finds a scan whose answer got lost, also after a restart, and never starts it twice",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    const runId = yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        yield* connect(kritt);
        kritt.nextLaunch = "lose-answer";
        const lost = yield* scans.launch(input(sha));
        assert.deepStrictEqual([lost.state, lost.resolution], ["waiting", "unknown"]);
        assert.strictEqual((yield* scans.launch(input(sha))).runId, lost.runId);
        return lost.runId;
      }),
    );
    yield* onServer(
      Effect.gen(function* () {
        const found = yield* until(runId, ({ scanId }) => scanId !== null);
        assert.deepStrictEqual([found.resolution, found.state], ["reconciled", "queued"]);
        assert.lengthOf(kritt.sent("POST"), 1);
      }),
    );
  }),
);

test(
  "gives up a scan that Open Kritt never got, and can then try it again",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const runs = yield* IntegrationRunStore.IntegrationRunStore;
        yield* connect(kritt);
        const health = kritt.sent("GET", "/api/health").length;
        kritt.nextLaunch = "lose-request";
        const { runId } = yield* scans.launch(input(sha));
        yield* TestClock.adjust(Duration.minutes(11));
        yield* until(runId, ({ state }) => state === "failed");
        assert.lengthOf(kritt.sent("POST"), 1);
        assert.isAbove(kritt.sent("GET", "/api/health").length, health);

        const failed = Option.getOrThrow(yield* runs.get(runId));
        assert.deepStrictEqual((yield* scans.detail(failed)).operations, ["retry"]);
        const retried = yield* scans.retry(failed, "request-2");
        assert.deepStrictEqual(
          [retried.parentRunId, retried.attempt, retried.state],
          [runId, 2, "queued"],
        );
        assert.lengthOf(kritt.sent("POST"), 2);
      }),
    );
  }),
);

test(
  "asks the person when another scan runs, and sends the choice",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const runs = yield* IntegrationRunStore.IntegrationRunStore;
        yield* connect(kritt);
        yield* scans.launch(input(sha));
        const second = yield* scans.launch(input(sha, { requestId: "request-2" }));
        assert.deepStrictEqual([second.state, second.resolution], ["waiting", "policy-required"]);
        const chosen = yield* scans.choosePolicy({ runId: second.runId, policy: "queue" });
        assert.deepStrictEqual([chosen.state, chosen.scanId], ["queued", "101"]);
        assert.strictEqual(launchBodies(kritt).at(-1)?.launchPolicy, "queue");
        const twice = yield* Effect.flip(
          scans.choosePolicy({ runId: second.runId, policy: "immediate" }),
        );
        assert.strictEqual(twice.code, "not-allowed");

        const third = yield* scans.launch(input(sha, { requestId: "request-3" }));
        const cancelled = yield* scans.cancel(Option.getOrThrow(yield* runs.get(third.runId)));
        assert.strictEqual(cancelled.state, "cancelled");
        assert.lengthOf(kritt.scans, 2);
        assert.lengthOf(kritt.sent("PATCH"), 0);
      }),
    );
  }),
);

test(
  "keeps the fields that Open Kritt refused",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        yield* connect(kritt);
        const { configuration } = input(sha);
        const refused = yield* scans.launch(
          input(sha, { configuration: { ...configuration, workflowId: "gone" } }),
        );
        assert.deepStrictEqual([refused.state, refused.resolution], ["failed", "rejected"]);
        assert.strictEqual(refused.fieldErrors[0]?.field, "workflowId");
      }),
    );
  }),
);

test(
  "sends nothing for code that the project does not have, or for a request id in use",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const off = yield* Effect.flip(scans.launch(input(sha)));
        assert.strictEqual(off.code, "invalid-config");
        yield* connect(kritt);
        const refused = (changes: Partial<OpenKrittLaunchInput>) =>
          Effect.map(Effect.flip(scans.launch(input(sha, changes))), ({ code }) => code);
        const remote = { kind: "remote", repoFull: REPOSITORY, commitSha: sha } as const;
        assert.deepStrictEqual(
          [
            yield* refused({ source: { ...remote, repoFull: "someone/else" } }),
            yield* refused({ source: { ...remote, commitSha: "a".repeat(40) } }),
            yield* refused({ source: { kind: "local", snapshotId: "notcodex-gone" } }),
            yield* refused({ projectId: ProjectId.make("gone") }),
            yield* refused({ rescanOf: "open-kritt-gone" }),
          ],
          ["not-allowed", "not-allowed", "not-allowed", "not-found", "not-found"],
        );
        assert.lengthOf(kritt.sent("POST"), 0);

        yield* scans.launch(input(sha));
        const { configuration } = input(sha);
        assert.strictEqual(
          yield* refused({ configuration: { ...configuration, jobLimit: 9 } }),
          "invalid-config",
        );
        assert.lengthOf(kritt.sent("POST"), 1);
      }),
    );
  }),
);

test(
  "pauses, continues and stops a scan, and never sends a change that Open Kritt refuses",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        yield* connect(kritt);
        const { runId } = yield* scans.launch(input(sha));
        assert.strictEqual((yield* scans.pause(runId)).state, "queued");
        assert.lengthOf(kritt.sent("PATCH"), 0);

        kritt.update("100", { status: "running" });
        const paused = yield* scans.pause(runId);
        assert.deepStrictEqual(
          [paused.state, paused.waitingFor],
          ["waiting", "The scan is paused."],
        );
        assert.deepStrictEqual((yield* scans.detail(paused)).operations, ["cancel", "resume"]);
        assert.strictEqual((yield* scans.resume(paused)).state, "queued");
        const stopped = yield* scans.cancel(paused);
        assert.strictEqual(stopped.state, "cancelled");
        assert.deepStrictEqual(
          kritt.sent("PATCH").map(({ body }) => body),
          [{ status: "paused" }, { status: "pending" }, { status: "stopped" }],
        );
      }),
    );
  }),
);

test(
  "fails a scan that was deleted in Open Kritt, but not at the first missing answer",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        yield* connect(kritt);
        const { runId } = yield* scans.launch(input(sha));
        kritt.scans.clear();
        yield* missThreeTimes(kritt, runId, "/api/scans/100");
      }),
    );
  }),
);

test(
  "treats a scan id that now names another scan as a missing scan",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const findings = yield* OpenKrittFindings.OpenKrittFindings;
        yield* connect(kritt);
        const done = yield* scans.launch(input(sha));
        kritt.complete("100", [{ summary: "Ours." }]);
        yield* until(done.runId, ({ state }) => state === "succeeded");
        const active = yield* scans.launch(input(sha, { requestId: "request-2" }));
        kritt.update("101", { status: "running" });
        yield* until(active.runId, ({ state }) => state === "running");

        // Someone deleted the data of Open Kritt, and its ids began again.
        for (const id of ["100", "101"]) {
          kritt.complete(id, [{ summary: "Of another project." }]);
          kritt.update(id, { configuration: {} });
        }
        const listed = yield* findings.list(done.runId);
        assert.deepStrictEqual([listed.stale, listed.findings[0]?.summary], [true, "Ours."]);
        const failed = yield* missThreeTimes(kritt, active.runId, "/api/scans/101");
        assert.strictEqual(failed.findingCount, 0);

        const answer = yield* scans.launch(input(sha, { requestId: "request-3" }));
        kritt.update("102", { id: "100" });
        assert.match((yield* Effect.flip(scans.pause(answer.runId))).reason, /cannot read/);
      }),
    );
  }),
);

test(
  "says which address is refused, and connects to this computer over IPv6",
  Effect.gen(function* () {
    const { onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const { configure } = yield* OpenKrittConfiguration.OpenKrittConfiguration;
        const refused = yield* configure({
          settings: { enabled: true, serverUrl: "https://10.0.0.5" },
          acknowledgeRemoteServer: true,
        });
        assert.match(refused.problem ?? "", /private address/);

        const local = yield* serveFakeOpenKritt(0, "::1");
        const status = yield* configure({ settings: { enabled: true, serverUrl: local.url } });
        assert.strictEqual(status.health, "healthy");
      }),
    );
  }),
);

test(
  "keeps the findings when Open Kritt stops, and says that they can be old",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const findings = yield* OpenKrittFindings.OpenKrittFindings;
        const { status, test: testConnection } =
          yield* OpenKrittConfiguration.OpenKrittConfiguration;
        yield* connect(kritt);
        const { runId } = yield* scans.launch(input(sha));
        kritt.complete("100", [{}]);
        yield* until(runId, ({ state }) => state === "succeeded");
        yield* findings.list(runId);
        kritt.failWith = 503;
        const old = yield* findings.list(runId);
        assert.deepStrictEqual([old.stale, old.findings.length], [true, 1]);
        const down = yield* status;
        assert.deepStrictEqual(
          [down.health, down.problem],
          ["unreachable", "Could not connect to Open Kritt."],
        );
        kritt.failWith = null;
        assert.strictEqual((yield* testConnection).health, "healthy");
      }),
    );
  }),
);

test(
  "keeps the token out of the database and away from another server",
  Effect.gen(function* () {
    const { kritt, sha, onServer } = yield* setup;
    const other = yield* serveFakeOpenKritt();
    kritt.token = "kritt-secret";
    yield* onServer(
      Effect.gen(function* () {
        const { configure } = yield* OpenKrittConfiguration.OpenKrittConfiguration;
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const sql = yield* SqlClient.SqlClient;
        const bearer = { enabled: true, serverUrl: kritt.url, authMode: "bearer" } as const;
        assert.match(
          (yield* Effect.flip(configure({ settings: bearer }))).reason,
          /Enter the access token/,
        );
        const wrong = yield* configure({ settings: bearer, token: "wrong" });
        assert.strictEqual(wrong.health, "unauthorized");
        const right = yield* configure({ settings: {}, token: "kritt-secret" });
        assert.deepStrictEqual([right.health, right.tokenConfigured], ["healthy", true]);
        assert.notInclude(Object.values(right).map(String).join(), "kritt-secret");
        const rows = yield* sql<{
          value: string;
        }>`SELECT settings_json AS value FROM notcodex_open_kritt_settings`;
        assert.lengthOf(rows, 1);
        assert.notInclude(rows[0]?.value, "kritt-secret");

        const { runId } = yield* scans.launch(input(sha));
        const moved = { serverUrl: other.url };
        assert.match(
          (yield* Effect.flip(configure({ settings: moved }))).reason,
          /access token of the new server/,
        );
        assert.strictEqual(
          (yield* Effect.flip(configure({ settings: { ...moved, authMode: "none" } }))).code,
          "busy",
        );
        kritt.complete("100", []);
        yield* until(runId, ({ state }) => state === "succeeded");
        const next = yield* configure({ settings: { ...moved, authMode: "none" } });
        assert.deepStrictEqual([next.health, next.tokenConfigured], ["healthy", false]);
        assert.isTrue(other.requests.every(({ authorization }) => authorization === undefined));
        assert.isTrue((yield* scans.get(runId)).otherServer);
      }),
    );
  }),
);

test(
  "refuses an address that is not safe, and asks before it uses another computer",
  Effect.gen(function* () {
    const { onServer } = yield* setup;
    yield* onServer(
      Effect.gen(function* () {
        const { configure, status } = yield* OpenKrittConfiguration.OpenKrittConfiguration;
        const refused = (settings: OpenKrittConfigureInput["settings"]) =>
          Effect.map(Effect.flip(configure({ settings })), ({ reason }) => reason);
        assert.match(yield* refused({ enabled: true }), /Enter the address/);
        for (const serverUrl of [
          "http://kritt.example",
          "https://user:password@kritt.example",
          "file:///etc/passwd",
        ]) {
          assert.match(yield* refused({ enabled: true, serverUrl }), /must start with/);
        }
        const remote = { enabled: true, serverUrl: "https://kritt.example" };
        assert.match(yield* refused(remote), /not on this computer/);
        assert.match(
          yield* refused({
            serverUrl: "https://kritt.example",
            allowedPrivateAddresses: ["10.0.0.0/99"],
          }),
          /not a private address/,
        );
        assert.strictEqual((yield* status).health, "disabled");
      }),
    );
  }),
);

test(
  "scans files that were not pushed, and deletes the copy when the scan ends",
  Effect.gen(function* () {
    const { fs, path, kritt, cwd, snapshotRoot, onServer } = yield* setup;
    yield* fs.writeFileString(path.join(cwd, "draft.js"), "not in a commit");
    yield* fs.writeFileString(path.join(cwd, ".env"), "TOKEN=private");
    yield* onServer(
      Effect.gen(function* () {
        const scans = yield* OpenKrittScans.OpenKrittScans;
        const findings = yield* OpenKrittFindings.OpenKrittFindings;
        const snapshots = yield* OpenKrittSnapshots.OpenKrittSnapshots;
        const store = yield* OpenKrittStore.OpenKrittStore;
        assert.match((yield* Effect.flip(snapshots.preview({ projectId }))).reason, /Set a folder/);
        yield* connect(kritt, { snapshotRoot });
        const preview = yield* snapshots.preview({ projectId });
        assert.deepStrictEqual(preview.includedPaths, ["draft.js", "example.js"]);
        assert.include(preview.excludedPaths, ".env");
        const { snapshotId } = yield* snapshots.create({
          projectId,
          manifestDigest: preview.manifestDigest,
        });
        const source = { kind: "local", snapshotId } as const;
        const scan = yield* scans.launch(input("", { source }));
        assert.deepInclude(launchBodies(kritt)[0], { repo_kind: "local", repo_full: snapshotId });
        assert.strictEqual(
          (yield* Effect.flip(scans.launch(input("", { source, requestId: "request-2" })))).code,
          "not-allowed",
        );
        yield* snapshots.clean;
        assert.deepStrictEqual(yield* fs.readDirectory(snapshotRoot), [snapshotId]);
        assert.strictEqual(
          (yield* Effect.flip(connect(kritt, { snapshotRoot: null }))).code,
          "busy",
        );

        kritt.complete("100", [{}]);
        yield* until(scan.runId, ({ state }) => state === "succeeded");
        yield* snapshots.clean;
        assert.deepStrictEqual(yield* fs.readDirectory(snapshotRoot), []);
        assert.deepStrictEqual(yield* store.snapshots, []);
        const [finding] = (yield* findings.list(scan.runId)).findings;
        const noFix = yield* Effect.flip(
          findings.remediate({
            requestId: "fix-1",
            runId: scan.runId,
            findingId: finding?.id ?? "",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            runtimeMode: "approval-required",
          }),
        );
        assert.match(noFix.reason, /no commit to start a fix from/);
      }),
    );
  }),
);
