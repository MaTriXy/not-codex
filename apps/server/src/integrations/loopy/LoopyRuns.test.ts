import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { LoopyRunInput } from "@notcodex/contracts/integrations/loopy";
import type { IntegrationRun, IntegrationRunState } from "@notcodex/contracts/integrations/runs";
import { Project } from "@notcodex/contracts/project";
import { ProviderInstanceId } from "@notcodex/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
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

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AgentRuns from "../AgentRuns.ts";
import * as IntegrationRunStore from "../IntegrationRunStore.ts";
import * as IntegrationSecrets from "../IntegrationSecrets.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { guide } from "./authoring.ts";
import * as LoopyAuthoring from "./LoopyAuthoring.ts";
import * as LoopyRuns from "./LoopyRuns.ts";

const projectId = ProjectId.make("project-1");

const loop = (body: string, options: { readonly until: number; readonly caps?: string }) => `
loopspec: "0.1"
id: test-loop
meta: { name: Test loop }
pattern: react
state:
  store: journal
  vars:
    done: { type: int, init: 0 }
body:
${body}
terminate:
  signal: state-predicate
  until: "\${state.done >= ${options.until}}"
caps:
${options.caps ?? "  max_iterations: 5\n  on_cap_exceeded: fail"}
schedule: { mode: manual }
`;
const agentStep = (id: string, extra = "") =>
  `  - id: ${id}\n    kind: agent\n    harness: not-codex\n    prompt: Do ${id}\n${extra}`;
const count = "    on_done: { incr: done }\n";

const input = (changes: Partial<LoopyRunInput> = {}): LoopyRunInput => ({
  requestId: "request-1",
  projectId,
  yaml: guide.starter,
  inputs: {},
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "auto-accept-edits",
  stepTimeoutMinutes: 30,
  ...changes,
});

/** Agents that outlive the server, as threads do: the same key returns the same answer. */
const makeAgents = Effect.gen(function* () {
  const started = yield* Queue.unbounded<AgentRuns.AgentRunRequest>();
  const answers = new Map<
    string,
    Deferred.Deferred<AgentRuns.AgentRunResult, AgentRuns.AgentRunError>
  >();
  const keys: Array<string> = [];
  const stopped: Array<string> = [];
  const answer = (key: string) => {
    let found = answers.get(key);
    if (found === undefined) answers.set(key, (found = Deferred.makeUnsafe()));
    return found;
  };
  const layer = Layer.succeed(
    AgentRuns.AgentRuns,
    AgentRuns.AgentRuns.of({
      start: (request) =>
        Effect.gen(function* () {
          keys.push(request.key);
          yield* Queue.offer(started, request);
          return {
            projectId: request.projectId,
            threadId: ThreadId.make(`thread-${request.key}`),
            runId: RunId.make(`run-${request.key}`),
          };
        }),
      follow: ({ threadId }, { timeout }) =>
        Deferred.await(answer(threadId.slice("thread-".length))).pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.fail(new AgentRuns.AgentRunError({ outcome: "timed-out", threadId })),
          }),
        ),
      stop: ({ threadId }) => Effect.sync(() => void stopped.push(threadId)),
    }),
  );
  return {
    layer,
    keys,
    stopped,
    next: Queue.take(started),
    reply: (key: string, reply: string) =>
      Deferred.succeed(answer(key), { reply, tokens: 10 }).pipe(Effect.asVoid),
    fail: (key: string, detail: string) =>
      Deferred.fail(answer(key), new AgentRuns.AgentRunError({ outcome: "failed", detail })).pipe(
        Effect.asVoid,
      ),
  };
});
type Agents = Effect.Success<typeof makeAgents>;

const project = Schema.decodeSync(Project)({
  id: projectId,
  title: "Project",
  workspaceRoot: "/workspace",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
  deletedAt: null,
});
const layerWorkspace = Layer.succeed(
  WorkspaceReads.WorkspaceReads,
  WorkspaceReads.WorkspaceReads.of({
    project: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
    projects: Effect.succeed([project]),
    thread: () => Effect.succeedNone,
    threads: () => Effect.succeed([]),
  }),
);

/** Tells a test that a stored run changed. */
class StoredChanges extends Context.Service<StoredChanges, PubSub.PubSub<string>>()(
  "notcodex/integrations/loopy/LoopyRuns.test/StoredChanges",
) {}
/** Runs once, right after the next change is stored. */
let afterNextUpdate: Effect.Effect<void> = Effect.void;
const layerStore = Layer.effect(
  IntegrationRunStore.IntegrationRunStore,
  Effect.gen(function* () {
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    const changes = yield* StoredChanges;
    return IntegrationRunStore.IntegrationRunStore.of({
      ...store,
      update: (run, from) =>
        store.update(run, from).pipe(
          Effect.tap(() => PubSub.publish(changes, run.id)),
          Effect.tap(() => {
            const next = afterNextUpdate;
            afterNextUpdate = Effect.void;
            return next;
          }),
        ),
    });
  }),
).pipe(
  Layer.provide(IntegrationRunStore.layer),
  Layer.provideMerge(Layer.effect(StoredChanges, PubSub.unbounded<string>())),
);

/** What stays when a server stops: its disk. */
const layerDisk = Layer.mergeAll(Sqlite.layerMemory, ServerSecretStore.layer).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "notcodex-loopy-runs-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layerSecureRandom)),
);

/** Runs `use` on a server that stops after it. */
const onServer = <A, E, R>(agents: Agents, use: Effect.Effect<A, E, R>) =>
  use.pipe(
    Effect.provide(
      LoopyRuns.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            layerStore,
            IntegrationSecrets.layer,
            layerWorkspace,
            LoopyAuthoring.layer,
            agents.layer,
          ),
        ),
      ),
      { local: true },
    ),
  );

const until = Effect.fnUntraced(function* (id: string, state: IntegrationRunState) {
  const store = yield* IntegrationRunStore.IntegrationRunStore;
  const changes = yield* PubSub.subscribe(yield* StoredChanges);
  while (true) {
    const run = Option.getOrThrow(yield* store.get(id));
    if (run.state === state) return run;
    if (run.completedAt !== null) return assert.fail(`${run.state}: ${run.failure}`);
    yield* PubSub.take(changes);
  }
}, Effect.scoped);
const kinds = (run: IntegrationRun) => run.timeline.map(({ kind }) => kind);

it.effect("runs a loop from its start to its receipt", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const launched = yield* loopy.launch(input());
        assert.strictEqual(launched.state, "running");
        const step = yield* agents.next;
        assert.include(step.prompt, "Review the current work");
        assert.strictEqual(step.title, "Not Codex review loop 1.1");
        const during = yield* loopy.detail(yield* until(launched.id, "running"));
        assert.deepStrictEqual(during.operations, ["cancel"]);
        assert.strictEqual(during.live?.agentCallsStarted, 1);

        yield* agents.reply(step.key, "Done. API_KEY=sk-1234");
        const run = yield* until(launched.id, "succeeded");
        assert.strictEqual(run.output, "Done. API_KEY=[REDACTED]");
        assert.deepStrictEqual(kinds(run), ["queued", "started", "succeeded"]);
        assert.deepStrictEqual(run.threadIds, [ThreadId.make(`thread-${step.key}`)]);
        assert.strictEqual(run.verification?.engineVersion, "0.8.0");

        // The client did not see the answer and sends the same request again.
        assert.strictEqual((yield* loopy.launch(input())).state, "succeeded");
        assert.lengthOf(agents.keys, 1);
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("continues after a server restart without doing a step twice", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    const yaml = loop(agentStep("first") + agentStep("second", count), { until: 1 });
    const id = "loopy-request-1";
    const second = yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        yield* loopy.launch(input({ yaml }));
        yield* agents.reply((yield* agents.next).key, "first is done");
        return yield* agents.next;
      }),
    );
    // The server stopped inside the second step. Its agent was not stopped.
    assert.deepStrictEqual(agents.stopped, []);
    // It left its lock, and after a computer restart another program can have its process id.
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const lock = path.join(stateDir, "integrations/monkey-d-loopy/.loopy/runs", id, "lock");
    yield* (yield* FileSystem.FileSystem).writeFileString(lock, String(process.ppid));

    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const interrupted = yield* until(id, "interrupted");
        const { live, operations } = yield* loopy.detail(interrupted);
        assert.isNull(live);
        assert.deepStrictEqual(operations, ["cancel", "resume"]);

        yield* loopy.resume(interrupted);
        assert.strictEqual((yield* agents.next).key, second.key);
        yield* agents.reply(second.key, "second is done");
        const run = yield* until(id, "succeeded");
        assert.strictEqual(run.output, "second is done");
        assert.deepStrictEqual(kinds(run), [
          "queued",
          "started",
          "interrupted",
          "resumed",
          "succeeded",
        ]);
        assert.lengthOf(new Set(run.threadIds), 2);
        assert.lengthOf(run.threadIds, 2);
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("cancels an active run and its agent", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const run = yield* loopy.launch(input());
        const step = yield* agents.next;
        const cancelled = yield* loopy.cancel(run);
        assert.strictEqual(cancelled.state, "cancelled");
        assert.deepStrictEqual(agents.stopped, [`thread-${step.key}`]);
        assert.strictEqual((yield* loopy.cancel(cancelled)).state, "cancelled");
        assert.deepStrictEqual((yield* loopy.detail(cancelled)).operations, ["retry"]);
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("cancels a run while it is being stored", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const store = yield* IntegrationRunStore.IntegrationRunStore;
        // Between the first change of the run and its first step.
        afterNextUpdate = store.get("loopy-request-1").pipe(
          Effect.flatMap((run) => loopy.cancel(Option.getOrThrow(run))),
          Effect.orDie,
          Effect.asVoid,
        );
        yield* loopy.launch(input());
        yield* until("loopy-request-1", "cancelled");
        assert.lengthOf(agents.keys, 0);
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("cancels an interrupted run and the agent that still works on it", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    const step = yield* onServer(
      agents,
      Effect.gen(function* () {
        yield* (yield* LoopyRuns.LoopyRuns).launch(input());
        return yield* agents.next;
      }),
    );
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        yield* loopy.cancel(yield* until("loopy-request-1", "interrupted"));
        assert.deepStrictEqual(agents.stopped, [`thread-${step.key}`]);
        yield* until("loopy-request-1", "cancelled");
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("tries a failed run again as a new run with its own agents", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const launched = yield* loopy.launch(input({ inputs: { branch: "main" } }));
        const step = yield* agents.next;
        yield* agents.fail(step.key, "no access, token=abc");
        const failed = yield* until(launched.id, "failed");
        assert.include(failed.failure, "The agent failed: no access");
        assert.notInclude(failed.failure, "abc");

        const refused = yield* Effect.flip(loopy.resume(failed));
        assert.strictEqual(refused.code, "not-allowed");

        const retry = yield* loopy.retry(failed, "request-2");
        assert.strictEqual(retry.parentRunId, launched.id);
        assert.strictEqual(retry.attempt, 2);
        const again = yield* agents.next;
        assert.notStrictEqual(again.key, step.key);
        yield* agents.reply(again.key, "ok");
        yield* until(retry.id, "succeeded");

        // The id of the retry cannot start another run.
        const clash = yield* Effect.flip(loopy.launch(input({ requestId: "request-2" })));
        assert.strictEqual(clash.code, "invalid-config");
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("asks a person at each breakpoint, also after a restart", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    const yaml = loop(
      `  - id: gate\n    kind: breakpoint\n    ask: Go on?\n${agentStep("work", count)}`,
      { until: 2 },
    );
    const id = "loopy-request-1";
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        yield* loopy.launch(input({ yaml }));
        const waiting = yield* until(id, "waiting");
        assert.strictEqual(waiting.waitingFor, "Go on?");
        assert.lengthOf(agents.keys, 0);
      }),
    );
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        yield* loopy.resume(yield* until(id, "waiting"));
        yield* agents.reply((yield* agents.next).key, "one");
        // One approval covers one breakpoint. The second round asks again.
        const again = yield* until(id, "waiting");
        assert.lengthOf(agents.keys, 1);
        yield* loopy.resume(again);
        yield* agents.reply((yield* agents.next).key, "two");
        yield* until(id, "succeeded");
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("stops an agent that works longer than one step may", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const launched = yield* loopy.launch(input({ stepTimeoutMinutes: 1 }));
        const step = yield* agents.next;
        yield* TestClock.adjust(Duration.minutes(1));
        const failed = yield* until(launched.id, "failed");
        assert.include(failed.failure, "did not finish in time");
        assert.deepStrictEqual(agents.stopped, [`thread-${step.key}`]);
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("refuses a run that cannot start or continue", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const code = (changes: Partial<LoopyRunInput>) =>
          Effect.flip(loopy.launch(input(changes))).pipe(Effect.map((error) => error.code));
        assert.strictEqual(yield* code({ yaml: "hello: world" }), "invalid-spec");
        assert.strictEqual(yield* code({ projectId: ProjectId.make("other") }), "not-found");
        const store = yield* IntegrationRunStore.IntegrationRunStore;
        assert.lengthOf((yield* store.list({ limit: 9 })).runs, 0);

        yield* loopy.launch(input());
        yield* agents.next;
      }),
    );
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const secrets = yield* IntegrationSecrets.IntegrationSecrets;
        const run = yield* until("loopy-request-1", "interrupted");
        const name = `run-${run.id}`;
        const saved = Option.getOrThrow(yield* secrets.get("monkey-d-loopy", name));
        yield* secrets.set("monkey-d-loopy", name, saved.replace('"0.8.0"', '"0.7.0"'));
        assert.strictEqual((yield* Effect.flip(loopy.resume(run))).code, "version-mismatch");
        yield* secrets.remove("monkey-d-loopy", name);
        assert.strictEqual((yield* Effect.flip(loopy.resume(run))).code, "recovery-data-missing");
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);

it.effect("deletes the journal and the private input of a forgotten run", () =>
  Effect.gen(function* () {
    const agents = yield* makeAgents;
    yield* onServer(
      agents,
      Effect.gen(function* () {
        const loopy = yield* LoopyRuns.LoopyRuns;
        const secrets = yield* IntegrationSecrets.IntegrationSecrets;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const path = yield* Path.Path;
        const fileSystem = yield* FileSystem.FileSystem;
        const run = yield* loopy.launch(input());
        yield* agents.reply((yield* agents.next).key, "ok");
        const done = yield* until(run.id, "succeeded");
        const journal = path.join(
          stateDir,
          "integrations",
          "monkey-d-loopy",
          ".loopy",
          "runs",
          run.id,
        );
        assert.isTrue(yield* fileSystem.exists(journal));
        yield* loopy.forget([done]);
        assert.isFalse(yield* fileSystem.exists(journal));
        assert.isTrue(Option.isNone(yield* secrets.get("monkey-d-loopy", `run-${run.id}`)));
      }),
    );
  }).pipe(Effect.provide(layerDisk)),
);
