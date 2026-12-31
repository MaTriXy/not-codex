import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type { LoopyRunInput } from "@notcodex/contracts/integrations/loopy";
import type {
  IntegrationRequestId,
  IntegrationRun,
  IntegrationRunDetail,
  IntegrationRunEventKind,
  IntegrationRunState,
} from "@notcodex/contracts/integrations/runs";
import type { ThreadId } from "@notcodex/contracts/baseSchemas";
import { loadSpecFromYaml, type LoopSpec } from "@loopyc/core";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import { forkParked, withoutParentSpan } from "../../serverActivation.ts";
import * as AgentRuns from "../AgentRuns.ts";
import type { IntegrationConnector } from "../IntegrationConnector.ts";
import * as IntegrationRunStore from "../IntegrationRunStore.ts";
import { safeRunText } from "../runText.ts";
import * as WorkspaceReads from "../WorkspaceReads.ts";
import { LOOPY_ENGINE_VERSION } from "./authoringWorker.ts";
import * as engine from "./engine.ts";
import * as LoopyAuthoring from "./LoopyAuthoring.ts";
import * as RunData from "./runData.ts";

const SOURCE = "monkey-d-loopy";
const OUTPUT_LIMIT = 16_384;
const FAILURE_LIMIT = 4_096;
const THREAD_LIMIT = 100;

const encodeState = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isEngineError = Schema.is(engine.LoopyEngineError);

/** A run that this server process works on. Its fiber is the only writer of the stored run. */
interface LiveRun {
  run: IntegrationRun;
  cancelled: boolean;
  callsStarted: number;
  callsCompleted: number;
  activeThreadId: ThreadId | null;
  wakesAt: string | null;
}

const failWith = (
  code: IntegrationRequestError["code"],
  reason: string,
  cause?: unknown,
): IntegrationRequestError =>
  new IntegrationRequestError({ code, reason, ...(cause === undefined ? {} : { cause }) });

/** Runs loops in the background of the server, and keeps their stored runs correct. */
export class LoopyRuns extends Context.Service<
  LoopyRuns,
  {
    /** Sending the same request again returns the run that it started. */
    readonly launch: (
      input: LoopyRunInput,
    ) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
  } & Pick<IntegrationConnector, "detail" | "cancel" | "resume" | "retry" | "forget">
>()("notcodex/integrations/loopy/LoopyRuns") {}

const make = Effect.gen(function* () {
  const store = yield* IntegrationRunStore.IntegrationRunStore;
  const agents = yield* AgentRuns.AgentRuns;
  const workspace = yield* WorkspaceReads.WorkspaceReads;
  const authoring = yield* LoopyAuthoring.LoopyAuthoring;
  const runData = yield* RunData.make;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(config.stateDir, "integrations", "monkey-d-loopy");
  const runDirectory = (id: string) => path.join(directory, ".loopy", "runs", id);
  const live = new Map<string, LiveRun>();
  const fibers = yield* FiberMap.make<string>();

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const storeFailed = Effect.mapError((cause: IntegrationRunStore.IntegrationRunStoreError) =>
    failWith("execution-failed", cause.message, cause),
  );

  const save = Effect.fnUntraced(function* (
    active: LiveRun,
    kind: IntegrationRunEventKind,
    state: IntegrationRunState,
    changes: Partial<IntegrationRun> = {},
  ) {
    const next = IntegrationRunStore.advanceRun(active.run, kind, state, yield* now, changes);
    if (yield* store.update(next, [active.run.state])) active.run = next;
    else yield* Effect.logWarning("A loop run changed outside its own fiber", { runId: next.id });
  });

  const runAgent = (active: LiveRun, input: LoopyRunInput) =>
    Effect.fn("LoopyRuns.runAgent")(function* (step: engine.AgentStep) {
      active.callsStarted += 1;
      const agent = yield* agents.start({
        key: step.key,
        projectId: input.projectId,
        title: `${active.run.title} ${step.place}`,
        prompt: step.prompt,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
      });
      active.activeThreadId = agent.threadId;
      if (!active.run.threadIds.includes(agent.threadId)) {
        const next: IntegrationRun = {
          ...active.run,
          threadIds: [...active.run.threadIds, agent.threadId].slice(-THREAD_LIMIT),
          updatedAt: yield* now,
        };
        if (yield* store.update(next, [active.run.state])) active.run = next;
      }
      const stop = (reason: string) =>
        agents.stop(agent, reason).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not stop the agent of a loop", {
              threadId: agent.threadId,
              cause,
            }),
          ),
        );
      const result = yield* Effect.interruptible(
        agents.follow(agent, { timeout: Duration.minutes(input.stepTimeoutMinutes) }),
      ).pipe(
        Effect.tapError((error) =>
          error.outcome === "timed-out" ? stop("The loop step took too long") : Effect.void,
        ),
        // The agent keeps its work when the server stops, so that the step can be taken up again.
        Effect.onInterrupt(() =>
          active.cancelled ? stop("Its loop run was cancelled") : Effect.void,
        ),
      );
      active.callsCompleted += 1;
      active.activeThreadId = null;
      active.run = { ...active.run, output: safeRunText(result.reply, OUTPUT_LIMIT) };
      return result;
      // Uninterruptible up to `follow`: a started agent is always known, so it can be stopped.
    }, Effect.uninterruptible);

  const work = Effect.fn("LoopyRuns.work")(function* (
    active: LiveRun,
    input: LoopyRunInput,
    spec: LoopSpec,
    approved: boolean,
  ) {
    // The person stopped it while it was being stored.
    if (active.cancelled) return yield* Effect.interrupt;
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    // The engine writes its journals with open modes, and a journal holds prompts and answers.
    yield* fileSystem.chmod(directory, 0o700);
    // This server owns the state directory, and this fiber the run, so a lock is one that a stopped
    // server left. Its process id can belong to any program after the computer restarts.
    yield* fileSystem.remove(path.join(runDirectory(active.run.id), "lock"), { force: true });
    let outcome = yield* engine.advance({
      directory,
      runId: active.run.id,
      spec,
      inputs: input.inputs,
      approved,
      runAgent: runAgent(active, input),
    });
    while (outcome.type === "sleeping") {
      active.wakesAt = DateTime.formatIso(DateTime.makeUnsafe(outcome.wakeAt));
      yield* Effect.sleep(
        Duration.millis(Math.max(0, outcome.wakeAt - (yield* Clock.currentTimeMillis))),
      );
      active.wakesAt = null;
      outcome = yield* engine.advance({
        directory,
        runId: active.run.id,
        spec,
        inputs: input.inputs,
        approved: false,
        runAgent: runAgent(active, input),
      });
    }
    switch (outcome.type) {
      case "needs-approval":
        return yield* save(active, "waiting", "waiting", {
          waitingFor: safeRunText(outcome.ask, FAILURE_LIMIT),
        });
      case "failed":
        return yield* save(active, "failed", "failed", {
          failure: safeRunText(outcome.reason, FAILURE_LIMIT),
        });
      case "completed":
        return yield* save(active, "succeeded", "succeeded", {
          output: active.run.output ?? safeRunText(encodeState(outcome.state), OUTPUT_LIMIT),
        });
    }
  });

  /** Gives the run to a fiber of this server. The run is in `live` before this returns. */
  const start = Effect.fn("LoopyRuns.start")(function* (
    active: LiveRun,
    input: LoopyRunInput,
    spec: LoopSpec,
    approved: boolean,
  ) {
    const { id } = active.run;
    yield* work(active, input, spec, approved).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        const error = Cause.squash(cause);
        const reason =
          isEngineError(error) && error.cause instanceof Error
            ? error.cause.message
            : error instanceof Error
              ? error.message
              : "The loop stopped with an unknown error.";
        return Effect.logWarning("A loop run failed", { runId: id, cause }).pipe(
          Effect.andThen(
            save(active, "failed", "failed", { failure: safeRunText(reason, FAILURE_LIMIT) }),
          ),
        );
      }),
      Effect.onInterrupt(() =>
        // When the server stops, the run stays as it is, and the next start marks it interrupted.
        active.cancelled ? save(active, "cancelled", "cancelled").pipe(Effect.ignore) : Effect.void,
      ),
      Effect.catch((cause) =>
        Effect.logError("Could not save the end of a loop run", { runId: id, cause }),
      ),
      Effect.ensuring(Effect.sync(() => live.delete(id))),
      withoutParentSpan,
      FiberMap.run(fibers, id),
    );
  });

  const verified = Effect.fn("LoopyRuns.verified")(function* (yaml: string) {
    const result = yield* authoring.check({ yaml });
    const spec = result.ready ? loadSpecFromYaml(yaml).spec : undefined;
    if (spec === undefined) {
      const problem = result.diagnostics.find(({ level }) => level === "error");
      return yield* failWith("invalid-spec", problem?.message ?? "The loop did not verify.");
    }
    return { spec, result };
  });

  const newLive = (run: IntegrationRun): LiveRun => ({
    run,
    cancelled: false,
    callsStarted: 0,
    callsCompleted: 0,
    activeThreadId: null,
    wakesAt: null,
  });

  const launchAs = Effect.fn("LoopyRuns.launch")(function* (
    input: LoopyRunInput,
    parent: IntegrationRun | null,
  ) {
    const id = `loopy-${input.requestId}`;
    const existing = yield* store.get(id).pipe(storeFailed);
    const sameRequest = (run: IntegrationRun) =>
      run.projectId === input.projectId && run.parentRunId === (parent?.id ?? null)
        ? Effect.succeed(run)
        : failWith("invalid-config", "This request id belongs to another run.");
    if (Option.isSome(existing)) return yield* sameRequest(existing.value);

    const project = yield* workspace
      .project(input.projectId)
      .pipe(Effect.mapError((cause) => failWith("execution-failed", cause.message, cause)));
    if (Option.isNone(project)) {
      return yield* failWith("not-found", "The project does not exist on this server.");
    }
    const { spec, result } = yield* verified(input.yaml);
    const createdAt = yield* now;
    const queued: IntegrationRun = {
      id,
      source: SOURCE,
      title: safeRunText(spec.meta?.name?.trim() || spec.id, 500),
      state: "queued",
      projectId: input.projectId,
      parentRunId: parent?.id ?? null,
      attempt: (parent?.attempt ?? 0) + 1,
      threadIds: [],
      output: null,
      failure: null,
      waitingFor: null,
      verification: {
        score: result.score,
        engineVersion: result.engineVersion,
        warningCount: result.diagnostics.filter(({ level }) => level === "warning").length,
      },
      timeline: [{ kind: "queued", occurredAt: createdAt }],
      createdAt,
      startedAt: null,
      completedAt: null,
      updatedAt: createdAt,
    };
    return yield* Effect.gen(function* () {
      if (live.has(id) || !(yield* store.insert(queued).pipe(storeFailed))) {
        const winner = yield* store.get(id).pipe(storeFailed);
        return Option.isSome(winner)
          ? yield* sameRequest(winner.value)
          : yield* failWith("busy", "This run is being started already.");
      }
      const active = newLive(queued);
      live.set(id, active);
      yield* runData.save(id, input).pipe(
        Effect.andThen(save(active, "started", "running", { startedAt: createdAt })),
        Effect.catch((cause) =>
          save(active, "failed", "failed", { failure: "The run could not be saved." }).pipe(
            Effect.ignore,
            Effect.andThen(Effect.sync(() => live.delete(id))),
            Effect.andThen(failWith("execution-failed", "The run could not be saved.", cause)),
          ),
        ),
      );
      yield* start(active, input, spec, false);
      return active.run;
    }).pipe(Effect.uninterruptible);
  });

  const storedInput = Effect.fnUntraced(function* (run: IntegrationRun) {
    const stored = yield* runData.read(run.id);
    if (Option.isNone(stored)) {
      return yield* failWith(
        "recovery-data-missing",
        "The server no longer has the private data that this run needs to continue.",
      );
    }
    return stored.value;
  });

  const resume = Effect.fn("LoopyRuns.resume")(function* (run: IntegrationRun) {
    if (run.state !== "waiting" && run.state !== "interrupted") {
      return yield* failWith(
        "not-allowed",
        "Only a run that waits or was interrupted can continue.",
      );
    }
    const { engineVersion, input } = yield* storedInput(run);
    if (engineVersion !== LOOPY_ENGINE_VERSION) {
      return yield* failWith(
        "version-mismatch",
        `This run started with loop engine ${engineVersion}, and this server has ${LOOPY_ENGINE_VERSION}. Cancel it and try again.`,
      );
    }
    const { spec } = yield* verified(input.yaml);
    return yield* Effect.gen(function* () {
      if (live.has(run.id)) return yield* failWith("busy", "This run is active already.");
      const active = newLive(run);
      live.set(run.id, active);
      yield* save(active, "resumed", "running", { waitingFor: null }).pipe(
        storeFailed,
        Effect.tapError(() => Effect.sync(() => live.delete(run.id))),
      );
      if (active.run.state !== "running") {
        live.delete(run.id);
        return yield* failWith("busy", "The run changed. Look at it again.");
      }
      yield* start(active, input, spec, run.state === "waiting");
      return active.run;
    }).pipe(Effect.uninterruptible);
  });

  const cancel = Effect.fn("LoopyRuns.cancel")(function* (run: IntegrationRun) {
    const active = live.get(run.id);
    if (active !== undefined) {
      active.cancelled = true;
      // Waits until the agent was asked to stop and the run is stored as cancelled.
      yield* FiberMap.remove(fibers, run.id);
      return active.run;
    }
    if (run.completedAt !== null) return run;
    // The agent of an interrupted run can work again, because the app continues threads by itself.
    const threadId = run.threadIds.at(-1);
    if (run.state === "interrupted" && threadId !== undefined) {
      yield* agents
        .stop({ threadId }, "Its loop run was cancelled")
        .pipe(Effect.mapError((cause) => failWith("execution-failed", cause.message, cause)));
    }
    const stopped = newLive(run);
    yield* save(stopped, "cancelled", "cancelled", { waitingFor: null }).pipe(storeFailed);
    return stopped.run;
  });

  const detail = Effect.fn("LoopyRuns.detail")(function* (run: IntegrationRun) {
    const active = live.get(run.id);
    const operations: IntegrationRunDetail["operations"] =
      run.state === "failed" || run.state === "cancelled"
        ? ["retry"]
        : run.state === "succeeded"
          ? []
          : active === undefined
            ? ["cancel", "resume"]
            : ["cancel"];
    if (active === undefined) return { live: null, operations };
    const thread =
      active.activeThreadId === null
        ? Option.none()
        : yield* workspace.thread(active.activeThreadId).pipe(Effect.orElseSucceed(Option.none));
    return {
      live: {
        agentCallsStarted: active.callsStarted,
        agentCallsCompleted: active.callsCompleted,
        activeThreadId: active.activeThreadId,
        needsAnswer: Option.exists(thread, (shell) => shell.pendingRuntimeRequest !== null),
        wakesAt: active.wakesAt,
      },
      operations,
    };
  });

  // No fiber of an earlier server is left, so a run that still looks active was cut short.
  yield* forkParked(
    store.listByState({ source: SOURCE, states: ["queued", "running"] }).pipe(
      Effect.flatMap(
        Effect.forEach(
          (run) =>
            live.has(run.id) ? Effect.void : save(newLive(run), "interrupted", "interrupted"),
          { discard: true },
        ),
      ),
      Effect.catch((cause) => Effect.logError("Could not mark interrupted loop runs", { cause })),
    ),
  );

  return LoopyRuns.of({
    launch: Effect.fn("LoopyRuns.launch")((input) => launchAs(input, null)),
    detail,
    cancel,
    resume,
    retry: Effect.fn("LoopyRuns.retry")(function* (
      run: IntegrationRun,
      requestId: IntegrationRequestId,
    ) {
      if (run.state !== "failed" && run.state !== "cancelled") {
        return yield* failWith("not-allowed", "Only a failed or cancelled run can be tried again.");
      }
      const { input } = yield* storedInput(run);
      return yield* launchAs({ ...input, requestId }, run);
    }),
    forget: Effect.fn("LoopyRuns.forget")(
      Effect.forEach(
        ({ id }: IntegrationRun) =>
          runData.remove(id).pipe(
            Effect.andThen(
              fileSystem.remove(runDirectory(id), {
                recursive: true,
                force: true,
              }),
            ),
            Effect.catch((cause) =>
              Effect.logWarning("Could not delete the files of a loop run", { runId: id, cause }),
            ),
          ),
        { discard: true },
      ),
    ),
  });
});

export const layer = Layer.effect(LoopyRuns, make);
