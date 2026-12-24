import {
  EnvironmentId,
  EventId,
  MessageId,
  ORCHESTRATION_WS_METHODS,
  OrchestrationGetSnapshotError,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThread,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationThreadStreamItem,
} from "@notcodex/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import * as RpcSession from "../rpc/session.ts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  makeEnvironmentThreadState,
  ThreadSnapshotLoader,
  type EnvironmentThreadState,
} from "./threads.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const THREAD_ID = ThreadId.make("thread-1");
const CACHED_SNAPSHOT_SEQUENCE = 7;
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: TARGET.wsBaseUrl,
  httpAuthorization: null,
  target: TARGET,
};
const DESCRIPTOR = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  serverVersion: "1.0.0",
  databaseMigration: 86,
  platform: { os: "linux" as const, arch: "x64" as const },
  capabilities: { repositoryIdentity: true },
};
const BASE_THREAD: OrchestrationThread = {
  id: THREAD_ID,
  projectId: ProjectId.make("project-1"),
  title: "Cached thread",
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "main",
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  deletedAt: null,
  messages: [],
  proposedPlans: [],
  activities: [],
  checkpoints: [],
  session: null,
};
const ACTIVE_THREAD: OrchestrationThread = {
  ...BASE_THREAD,
  latestTurn: {
    turnId: TurnId.make("turn-1"),
    state: "running",
    requestedAt: "2026-04-01T00:01:00.000Z",
    startedAt: "2026-04-01T00:01:00.000Z",
    completedAt: null,
    assistantMessageId: null,
  },
  session: {
    threadId: THREAD_ID,
    status: "running",
    providerName: "codex",
    runtimeMode: "full-access",
    activeTurnId: TurnId.make("turn-1"),
    lastError: null,
    updatedAt: "2026-04-01T00:01:00.000Z",
  },
};
const READY_THREAD: OrchestrationThread = {
  ...BASE_THREAD,
  session: {
    threadId: THREAD_ID,
    status: "ready",
    providerName: "codex",
    runtimeMode: "full-access",
    activeTurnId: null,
    lastError: null,
    updatedAt: "2026-04-01T00:00:00.000Z",
  },
};

type TestThreadInput = OrchestrationThreadStreamItem | Error;

function testSession(
  client: WsRpcProtocolClient,
  eventLogCursors = false,
  migration?: number,
): RpcSession.RpcSession {
  return {
    client,
    configEvents: Stream.never,
    ...(migration !== undefined
      ? { environment: { ...DESCRIPTOR, databaseMigration: migration } }
      : {}),
    initialConfig: Effect.succeed({
      threadSnapshotPagination: migration !== undefined,
      threadTextDeltas: eventLogCursors,
      eventLogCursors,
    } as never),
    ready: Effect.void,
    probe: Effect.void,
    closed: Effect.never,
  };
}

function awaitThreadState(
  observed: Queue.Queue<EnvironmentThreadState>,
  predicate: (state: EnvironmentThreadState) => boolean,
) {
  return Queue.take(observed).pipe(
    Effect.repeat({
      until: predicate,
    }),
  );
}

const makeHarness = Effect.fn("TestEnvironmentThreads.makeHarness")(function* (options?: {
  readonly cached?: OrchestrationThread;
  readonly eventLogId?: string;
  readonly eventLogCursors?: boolean;
  readonly endFirst?: boolean;
  readonly opening?: boolean;
  readonly load?: ThreadSnapshotLoader["Service"]["load"];
  readonly httpSnapshot?: Option.Option<OrchestrationThreadDetailSnapshot>;
}) {
  const inputs = yield* Queue.unbounded<TestThreadInput>();
  const observed = yield* Queue.unbounded<EnvironmentThreadState>();
  const latest = yield* Ref.make<EnvironmentThreadState>(EMPTY_ENVIRONMENT_THREAD_STATE);
  const retryCount = yield* Ref.make(0);
  const subscriptionCount = yield* Ref.make(0);
  const loaderCalls = yield* Ref.make(0);
  const lastSubscribeAfterSequence = yield* Ref.make<number | undefined>(undefined);
  const requests = yield* Queue.unbounded<{
    readonly afterSequence?: number;
    readonly eventLogId?: string;
    readonly requestCompletionMarker?: boolean;
  }>();
  const savedThreads = yield* Ref.make<ReadonlyArray<OrchestrationThreadDetailSnapshot>>([]);
  const removedThreads = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
  const supervisorState = yield* SubscriptionRef.make<SupervisorConnectionState>(
    AVAILABLE_CONNECTION_STATE,
  );
  const streamFrom = (queue: Queue.Queue<TestThreadInput>) =>
    Stream.fromQueue(queue).pipe(
      Stream.mapEffect((input) =>
        input instanceof Error ? Effect.fail(input) : Effect.succeed(input),
      ),
    );
  const client = {
    [ORCHESTRATION_WS_METHODS.subscribeThread]: (input: { readonly afterSequence?: number }) =>
      Stream.unwrap(
        Ref.updateAndGet(subscriptionCount, (count) => count + 1).pipe(
          Effect.tap(Ref.set(lastSubscribeAfterSequence, input.afterSequence)),
          Effect.tap(Queue.offer(requests, input)),
          Effect.map((count) =>
            options?.endFirst && count === 1 ? Stream.empty : streamFrom(inputs),
          ),
        ),
      ),
  } as unknown as WsRpcProtocolClient;
  const supervisorSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    options?.opening ? Option.none() : Option.some(testSession(client, options?.eventLogCursors)),
  );
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
    Option.some(options?.opening ? { ...PREPARED, descriptor: DESCRIPTOR } : PREPARED),
  );
  const snapshotLoader = ThreadSnapshotLoader.of({
    load: (connection, threadId, window) =>
      Ref.update(loaderCalls, (count) => count + 1).pipe(
        Effect.andThen(() =>
          options?.load
            ? options.load(connection, threadId, window)
            : Effect.succeed(
                threadId === THREAD_ID
                  ? (options?.httpSnapshot ?? Option.none<OrchestrationThreadDetailSnapshot>())
                  : Option.none<OrchestrationThreadDetailSnapshot>(),
              ),
        ),
      ),
  });
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: supervisorState,
    session: supervisorSession,
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Ref.update(retryCount, (count) => count + 1),
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const cache = Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeed(Option.none()),
    saveShell: () => Effect.void,
    loadThread: (_environmentId, threadId) =>
      Effect.succeed(
        threadId === THREAD_ID && options?.cached !== undefined
          ? Option.some({
              snapshotSequence: CACHED_SNAPSHOT_SEQUENCE,
              thread: options.cached,
              ...(options.eventLogId ? { eventLogId: options.eventLogId } : {}),
            })
          : Option.none(),
      ),
    saveThread: (_environmentId, thread) =>
      Ref.update(savedThreads, (current) => [...current, thread]),
    removeThread: (_environmentId, threadId) =>
      Ref.update(removedThreads, (current) => [...current, threadId]),
    loadServerConfig: () => Effect.succeed(Option.none()),
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeed(Option.none()),
    saveVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const threadState = yield* makeEnvironmentThreadState(THREAD_ID).pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.provideService(Persistence.EnvironmentCacheStore, cache),
    Effect.provideService(ThreadSnapshotLoader, snapshotLoader),
  );
  yield* SubscriptionRef.changes(threadState).pipe(
    Stream.runForEach((state) =>
      Ref.set(latest, state).pipe(Effect.andThen(Queue.offer(observed, state))),
    ),
    Effect.forkScoped,
  );

  return {
    inputs,
    requests,
    observed,
    latest,
    retryCount,
    subscriptionCount,
    loaderCalls,
    lastSubscribeAfterSequence,
    supervisorState,
    supervisorSession,
    prepared,
    confirm: (migration = 86) =>
      SubscriptionRef.set(supervisorSession, Option.some(testSession(client, true, migration))),
    savedThreads,
    removedThreads,
    replaceSession: SubscriptionRef.set(
      supervisorSession,
      Option.some(testSession(client, options?.eventLogCursors)),
    ),
  };
});

const snapshot = (thread: OrchestrationThread): OrchestrationThreadStreamItem => ({
  kind: "snapshot",
  snapshot: {
    snapshotSequence: 1,
    thread,
  },
});

const titleUpdated = (title: string, sequence = 2): OrchestrationThreadStreamItem => ({
  kind: "event",
  event: {
    eventId: EventId.make("event-title"),
    sequence,
    occurredAt: "2026-04-01T01:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    type: "thread.meta-updated",
    payload: {
      threadId: THREAD_ID,
      title,
      updatedAt: "2026-04-01T01:00:00.000Z",
    },
  },
});

const sessionRunning = (sequence: number): OrchestrationThreadStreamItem => ({
  kind: "event",
  event: {
    eventId: EventId.make("event-session-running"),
    sequence,
    occurredAt: "2026-04-01T01:01:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    type: "thread.session-set",
    payload: {
      threadId: THREAD_ID,
      session: {
        threadId: THREAD_ID,
        status: "running",
        providerName: "codex",
        runtimeMode: "full-access",
        activeTurnId: TurnId.make("turn-1"),
        lastError: null,
        updatedAt: "2026-04-01T01:01:00.000Z",
      },
    },
  },
});

const deleted = (): OrchestrationThreadStreamItem => ({
  kind: "event",
  event: {
    eventId: EventId.make("event-deleted"),
    sequence: 3,
    occurredAt: "2026-04-01T02:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    type: "thread.deleted",
    payload: {
      threadId: THREAD_ID,
      deletedAt: "2026-04-01T02:00:00.000Z",
    },
  },
});

describe("EnvironmentThreads", () => {
  it.effect("loads the first page while opening and commits its cursor after replay", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        opening: true,
        load: (_connection, id, window) =>
          Effect.sync(() => {
            expect(id).toBe(THREAD_ID);
            expect(window).toEqual({ turnLimit: 10 });
            return Option.some({
              thread: READY_THREAD,
              snapshotSequence: 4,
              eventLogId: "initial",
            });
          }),
      });
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(h.loaderCalls)).toBe(1);
      expect(Option.isNone((yield* Ref.get(h.latest)).data)).toBe(true);
      expect(yield* Queue.size(h.requests)).toBe(0);
      yield* h.confirm();
      expect(yield* Queue.take(h.requests)).toMatchObject({
        afterSequence: 4,
        eventLogId: "initial",
        turnLimit: 10,
      });
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(h.savedThreads)).toEqual([]);
      yield* Queue.offer(h.inputs, { kind: "synchronized", eventLogId: "confirmed", sequence: 5 });
      yield* awaitThreadState(h.observed, (s) => s.status === "live");
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(h.loaderCalls)).toBe(1);
      expect((yield* Ref.get(h.savedThreads)).at(-1)).toMatchObject({
        snapshotSequence: 5,
        eventLogId: "confirmed",
      });
    }),
  );

  it.effect(
    "cancels a slow opening page and takes the socket snapshot without another HTTP request",
    () =>
      Effect.gen(function* () {
        const cancelled = yield* Ref.make(false);
        const h = yield* makeHarness({
          opening: true,
          load: () => Effect.never.pipe(Effect.onInterrupt(() => Ref.set(cancelled, true))),
        });
        yield* TestClock.adjust("1 second");
        expect(yield* Ref.get(h.loaderCalls)).toBe(1);
        yield* h.confirm();
        yield* TestClock.adjust("31 millis");
        expect((yield* Queue.take(h.requests)).afterSequence).toBeUndefined();
        expect(yield* Ref.get(cancelled)).toBe(true);
        expect(yield* Ref.get(h.loaderCalls)).toBe(1);
      }),
  );

  it.effect("interrupts a replaced route and takes only its successor's first page", () =>
    Effect.gen(function* () {
      const cancelled = yield* Ref.make(false);
      const replacement = {
        ...PREPARED,
        descriptor: DESCRIPTOR,
        httpBaseUrl: "https://replacement.example.test",
      };
      const h = yield* makeHarness({
        opening: true,
        load: (connection) =>
          connection === replacement
            ? Effect.succeedSome({
                thread: READY_THREAD,
                snapshotSequence: 3,
                eventLogId: "replacement",
              })
            : Effect.never.pipe(Effect.onInterrupt(() => Ref.set(cancelled, true))),
      });
      yield* TestClock.adjust("1 second");
      yield* SubscriptionRef.set(h.prepared, Option.some(replacement));
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(cancelled)).toBe(true);
      yield* h.confirm();
      expect(yield* Queue.take(h.requests)).toMatchObject({
        afterSequence: 3,
        eventLogId: "replacement",
      });
      expect(yield* Ref.get(h.loaderCalls)).toBe(2);
    }),
  );

  it.effect("drops the prepared page after a database migration", () =>
    Effect.gen(function* () {
      let count = 0;
      const h = yield* makeHarness({
        opening: true,
        load: () =>
          Effect.sync(() =>
            Option.some({
              thread: READY_THREAD,
              snapshotSequence: ++count,
              eventLogId: count === 1 ? "stale" : "new",
            }),
          ),
      });
      yield* TestClock.adjust("1 second");
      yield* h.confirm(87);
      expect(yield* Queue.take(h.requests)).toMatchObject({ afterSequence: 2, eventLogId: "new" });
      expect(yield* Ref.get(h.loaderCalls)).toBe(2);
    }),
  );

  it.effect("skips the opening request for cached threads", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ opening: true, cached: READY_THREAD, eventLogId: "cached" });
      yield* TestClock.adjust("1 second");
      yield* h.confirm();
      expect(yield* Queue.take(h.requests)).toMatchObject({
        afterSequence: 7,
        eventLogId: "cached",
      });
      expect(yield* Ref.get(h.loaderCalls)).toBe(0);
    }),
  );

  it.effect("publishes cached data immediately from a warm cache", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      const state = yield* awaitThreadState(harness.observed, (value) => Option.isSome(value.data));

      expect(Option.getOrThrow(state.data)).toEqual(BASE_THREAD);
      expect(Option.isNone(state.error)).toBe(true);
    }),
  );

  it.effect(
    "replaces a cached thread after a restore and saves the new log only with its own body",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          cached: { ...BASE_THREAD, title: "Lost turn" },
          eventLogId: "old",
          eventLogCursors: true,
        });
        expect(yield* Queue.take(h.requests)).toMatchObject({
          eventLogId: "old",
          afterSequence: 7,
          requestCompletionMarker: true,
        });
        expect((yield* Ref.get(h.latest)).status).not.toBe("live");
        yield* Queue.offer(h.inputs, {
          kind: "snapshot",
          snapshot: { eventLogId: "restored", snapshotSequence: 3, thread: READY_THREAD },
        });
        yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 3, eventLogId: "restored" });
        const live = yield* awaitThreadState(h.observed, (s) => s.status === "live");
        expect(Option.getOrThrow(live.data)).toEqual(READY_THREAD);
        yield* Queue.offer(h.inputs, titleUpdated("New history", 4));
        yield* awaitThreadState(
          h.observed,
          (s) => Option.getOrUndefined(s.data)?.title === "New history",
        );
        yield* TestClock.adjust("550 millis");
        expect((yield* Ref.get(h.savedThreads)).at(-1)).toMatchObject({
          snapshotSequence: 4,
          eventLogId: "restored",
          thread: { title: "New history" },
        });
        yield* h.replaceSession;
        expect(yield* Queue.take(h.requests)).toMatchObject({
          eventLogId: "restored",
          afterSequence: 4,
        });
        yield* Queue.offer(h.inputs, {
          kind: "synchronized",
          sequence: 9,
          eventLogId: "restarted",
        });
        yield* awaitThreadState(h.observed, (s) => s.status === "synchronizing");
        yield* awaitThreadState(h.observed, (s) => s.status === "live");
        yield* h.replaceSession;
        expect(yield* Queue.take(h.requests)).toMatchObject({
          eventLogId: "restarted",
          afterSequence: 9,
        });
      }),
  );

  it.effect("removes an untagged cached thread missing from the restored server", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ cached: BASE_THREAD, eventLogCursors: true });
      const input = yield* Queue.take(h.requests);
      expect(input.requestCompletionMarker).toBe(true);
      expect(input.eventLogId).toBeUndefined();
      yield* Queue.offer(h.inputs, { kind: "thread-missing" });
      const gone = yield* awaitThreadState(h.observed, (s) => s.status === "deleted");
      expect(Option.isNone(gone.data)).toBe(true);
      yield* TestClock.adjust("550 millis");
      expect(yield* Ref.get(h.removedThreads)).toEqual([THREAD_ID]);
      expect(yield* Ref.get(h.savedThreads)).toEqual([]);
    }),
  );

  it.effect("retries an incomplete replay even when the server closes the stream cleanly", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        cached: BASE_THREAD,
        eventLogId: "original",
        eventLogCursors: true,
        endFirst: true,
      });
      yield* Queue.take(h.requests);
      yield* TestClock.adjust("300 millis");
      expect(yield* Ref.get(h.subscriptionCount)).toBe(2);
      expect(yield* Queue.take(h.requests)).toMatchObject({
        eventLogId: "original",
        afterSequence: 7,
      });
    }),
  );

  it.effect(
    "retries a stalled replay on the same session but leaves a quiet live thread alone",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          cached: BASE_THREAD,
          eventLogId: "before",
          eventLogCursors: true,
        });
        yield* Queue.take(h.requests);
        yield* TestClock.adjust("25 seconds");
        yield* Queue.offer(h.inputs, titleUpdated("Replaying", 8));
        yield* awaitThreadState(
          h.observed,
          (s) => Option.getOrUndefined(s.data)?.title === "Replaying",
        );
        yield* TestClock.adjust("10 seconds");
        expect(yield* Ref.get(h.subscriptionCount)).toBe(1);
        yield* TestClock.adjust("21 seconds");
        expect(yield* Queue.take(h.requests)).toMatchObject({
          eventLogId: "before",
          afterSequence: 8,
        });
        yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 8, eventLogId: "after" });
        yield* awaitThreadState(h.observed, (s) => s.status === "live");
        yield* TestClock.adjust("90 seconds");
        expect(yield* Ref.get(h.subscriptionCount)).toBe(2);
      }),
  );

  it.effect("applies compact text once across a replay and preserves its offset on reconnect", () =>
    Effect.gen(function* () {
      const now = "2026-04-01T01:00:00.000Z";
      const id = MessageId.make("assistant");
      const turnId = TurnId.make("t");
      const message = {
        id,
        turnId,
        role: "assistant" as const,
        text: "🦊",
        streaming: true,
        createdAt: now,
        updatedAt: now,
      };
      const h = yield* makeHarness({
        cached: { ...READY_THREAD, messages: [message] },
        eventLogId: "log",
        eventLogCursors: true,
      });
      expect(yield* Queue.take(h.requests)).toMatchObject({
        acceptTextDeltas: true,
        messageOffsets: [{ id, turnId, offset: 2 }],
      });
      const delta = {
        kind: "text-delta",
        target: "message",
        sequence: 8,
        occurredAt: now,
        id,
        offset: 2,
        chunk: "  ok",
      } as const;
      yield* Queue.offer(h.inputs, delta);
      yield* Queue.offer(h.inputs, delta);
      yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 9, eventLogId: "log" });
      const ready = yield* awaitThreadState(h.observed, (s) => s.status === "live");
      expect(Option.getOrThrow(ready.data).messages[0]?.text).toBe("🦊  ok");
      yield* h.replaceSession;
      expect(yield* Queue.take(h.requests)).toMatchObject({
        afterSequence: 9,
        messageOffsets: [{ id, turnId, offset: 6 }],
      });
      yield* Queue.offer(h.inputs, { ...delta, sequence: 10, offset: 6, chunk: "", done: true });
      yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 10, eventLogId: "log" });
      const final = yield* awaitThreadState(
        h.observed,
        (s) =>
          s.status === "live" && Option.getOrUndefined(s.data)?.messages[0]?.streaming === false,
      );
      const thread = Option.getOrThrow(final.data);
      expect(thread.messages[0]?.text).toBe("🦊  ok");
      expect(thread.latestTurn).toMatchObject({ assistantMessageId: id, state: "completed" });
    }),
  );

  it.effect(
    "replaces a bad prefix with a full snapshot without advancing the cached sequence",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          cached: READY_THREAD,
          eventLogId: "log",
          eventLogCursors: true,
        });
        yield* Queue.take(h.requests);
        yield* Queue.offer(h.inputs, {
          kind: "text-delta",
          sequence: 8,
          target: "message",
          id: MessageId.make("missing"),
          offset: 3,
          chunk: "wrong",
          occurredAt: "2026-04-01T01:00:00.000Z",
        });
        const retry = yield* Queue.take(h.requests);
        expect(retry.afterSequence).toBeUndefined();
        expect(retry).not.toHaveProperty("acceptTextDeltas");
        yield* Queue.offer(h.inputs, titleUpdated("Ignored until repaired", 10));
        yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 10, eventLogId: "old" });
        yield* Queue.offer(h.inputs, {
          kind: "snapshot",
          snapshot: {
            thread: { ...READY_THREAD, title: "Repaired" },
            snapshotSequence: 9,
            eventLogId: "log",
          },
        });
        yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 9, eventLogId: "log" });
        const live = yield* awaitThreadState(h.observed, (s) => s.status === "live");
        expect(Option.getOrThrow(live.data).title).toBe("Repaired");
        yield* TestClock.adjust("550 millis");
        expect((yield* Ref.get(h.savedThreads)).at(-1)).toMatchObject({
          eventLogId: "log",
          snapshotSequence: 9,
        });
      }),
  );

  it.effect(
    "reconstructs growing plans and task progress without changing ownership or usage",
    () =>
      Effect.gen(function* () {
        const occurredAt = "2026-04-01T01:00:00.000Z";
        const turnId = TurnId.make("turn");
        const id = EventId.make("progress");
        const plan = {
          id: "plan",
          turnId,
          planMarkdown: "## Plan",
          createdAt: occurredAt,
          updatedAt: occurredAt,
          implementedAt: null,
          implementationThreadId: null,
        };
        const activity = {
          id,
          turnId,
          kind: "task.progress",
          tone: "info" as const,
          summary: "agent",
          createdAt: occurredAt,
          sequence: 1,
          payload: { summary: "a", detail: "a", taskId: "task", usage: 12 },
        };
        const h = yield* makeHarness({
          cached: { ...READY_THREAD, proposedPlans: [plan], activities: [activity] },
          eventLogId: "log",
          eventLogCursors: true,
        });
        yield* Queue.take(h.requests);
        yield* Queue.offer(h.inputs, {
          kind: "text-delta",
          sequence: 8,
          target: "plan",
          id: "plan",
          offset: 7,
          chunk: "\n- test",
          occurredAt,
        });
        yield* Queue.offer(h.inputs, {
          kind: "text-delta",
          sequence: 9,
          target: "turn-item",
          id,
          offset: 1,
          chunk: "b",
          activitySequence: 4,
          occurredAt,
        });
        yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 9, eventLogId: "log" });
        const live = yield* awaitThreadState(h.observed, (s) => s.status === "live");
        const thread = Option.getOrThrow(live.data);
        expect(thread.proposedPlans).toEqual([{ ...plan, planMarkdown: "## Plan\n- test" }]);
        expect(thread.activities).toEqual([
          {
            ...activity,
            sequence: 4,
            payload: { ...activity.payload, detail: "ab", summary: "ab" },
          },
        ]);
      }),
  );

  it.effect("resumes a public summary without inventing task data", () =>
    Effect.gen(function* () {
      const occurredAt = "2026-04-01T01:00:00.000Z";
      const id = EventId.make("summary");
      const activity = {
        id,
        turnId: TurnId.make("turn"),
        kind: "reasoning.summary",
        tone: "info" as const,
        summary: "Reasoning summary",
        createdAt: occurredAt,
        payload: { detail: "a" },
      };
      const h = yield* makeHarness({
        cached: { ...READY_THREAD, activities: [activity] },
        eventLogId: "log",
        eventLogCursors: true,
      });
      expect(yield* Queue.take(h.requests)).toMatchObject({ acceptProviderProgressDeltas: true });
      yield* Queue.offer(h.inputs, {
        kind: "text-delta",
        sequence: 8,
        target: "turn-item",
        id,
        offset: 1,
        chunk: "b",
        occurredAt,
      });
      yield* Queue.offer(h.inputs, { kind: "synchronized", sequence: 8, eventLogId: "log" });
      const live = yield* awaitThreadState(h.observed, (s) => s.status === "live");
      expect(Option.getOrThrow(live.data).activities).toEqual([
        { ...activity, payload: { detail: "ab" } },
      ]);
    }),
  );

  it.effect("resumes a warm cache via afterSequence without an HTTP fetch", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });

      // The warm cache reaches live from the cached data, and a live event
      // applies on top of it.
      yield* Queue.offer(harness.inputs, titleUpdated("Live title", CACHED_SNAPSHOT_SEQUENCE + 1));
      yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Live title",
      );

      // The subscription resumed from the cached sequence and never fetched the
      // full snapshot over HTTP.
      expect(yield* Ref.get(harness.lastSubscribeAfterSequence)).toBe(CACHED_SNAPSHOT_SEQUENCE);
      expect(yield* Ref.get(harness.loaderCalls)).toBe(0);
    }),
  );

  it.effect("reduces live events and persists the latest thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* Queue.offer(harness.inputs, snapshot(BASE_THREAD));
      yield* Queue.offer(harness.inputs, titleUpdated("Live title"));

      const state = yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Live title",
      );
      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;

      expect(Option.getOrThrow(state.data).title).toBe("Live title");
      expect((yield* Ref.get(harness.savedThreads)).at(-1)?.thread.title).toBe("Live title");
      expect((yield* Ref.get(harness.savedThreads)).at(-1)?.snapshotSequence).toBe(2);
    }),
  );

  it.effect("does not persist active thread snapshots during streaming or teardown", () =>
    Effect.gen(function* () {
      const savedThreads = yield* Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({ cached: ACTIVE_THREAD });
          yield* awaitThreadState(
            harness.observed,
            (value) =>
              value.status === "live" &&
              Option.isSome(value.data) &&
              value.data.value.session?.status === "running",
          );

          yield* TestClock.adjust("500 millis");
          yield* Effect.yieldNow;

          expect(yield* Ref.get(harness.savedThreads)).toEqual([]);
          return harness.savedThreads;
        }),
      );

      expect(yield* Ref.get(savedThreads)).toEqual([]);
    }),
  );

  it.effect("drops a queued ready snapshot when the thread becomes active", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: READY_THREAD });
      yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.session?.status === "ready",
      );

      yield* Queue.offer(
        harness.inputs,
        titleUpdated("Queued before turn start", CACHED_SNAPSHOT_SEQUENCE + 1),
      );
      yield* awaitThreadState(
        harness.observed,
        (value) =>
          Option.isSome(value.data) && value.data.value.title === "Queued before turn start",
      );
      yield* Queue.offer(harness.inputs, sessionRunning(CACHED_SNAPSHOT_SEQUENCE + 2));
      yield* awaitThreadState(
        harness.observed,
        (value) => Option.isSome(value.data) && value.data.value.session?.status === "running",
      );

      yield* TestClock.adjust("500 millis");
      yield* Effect.yieldNow;

      expect(yield* Ref.get(harness.savedThreads)).toEqual([]);
    }),
  );

  it.effect("seeds the thread from the HTTP snapshot and resumes live events", () =>
    Effect.gen(function* () {
      const httpThread: OrchestrationThread = { ...BASE_THREAD, title: "HTTP title" };
      const harness = yield* makeHarness({
        httpSnapshot: Option.some({ snapshotSequence: 1, thread: httpThread }),
      });
      // No socket snapshot is pushed; only a live event arrives over the socket.
      // It can only be applied if the HTTP snapshot already seeded the thread.
      yield* Queue.offer(harness.inputs, titleUpdated("Live title", 2));

      const state = yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Live title",
      );

      expect(Option.getOrThrow(state.data).title).toBe("Live title");
      // Cold cache: the full snapshot was loaded over HTTP and the socket
      // resumed from that snapshot's sequence.
      expect(yield* Ref.get(harness.loaderCalls)).toBeGreaterThanOrEqual(1);
      expect(yield* Ref.get(harness.lastSubscribeAfterSequence)).toBe(1);
    }),
  );

  it.effect("ignores replayed thread events at or below the snapshot sequence", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* Queue.offer(harness.inputs, snapshot(BASE_THREAD));
      yield* Queue.offer(harness.inputs, titleUpdated("Replayed title", 1));
      yield* Queue.offer(harness.inputs, titleUpdated("Live title", 2));

      const state = yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Live title",
      );

      expect(Option.getOrThrow(state.data).title).toBe("Live title");
    }),
  );

  it.effect("removes cached data when the thread is deleted", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* Queue.offer(harness.inputs, snapshot(BASE_THREAD));
      yield* Queue.offer(harness.inputs, deleted());

      const state = yield* awaitThreadState(
        harness.observed,
        (value) => value.status === "deleted",
      );

      expect(Option.isNone(state.data)).toBe(true);
      expect(yield* Ref.get(harness.removedThreads)).toEqual([THREAD_ID]);
    }),
  );

  it.effect("preserves data after a domain failure and resumes on a replacement session", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* Queue.offer(harness.inputs, snapshot(BASE_THREAD));
      yield* Queue.offer(harness.inputs, new Error("stream failed"));

      const state = yield* awaitThreadState(harness.observed, (value) =>
        Option.isSome(value.error),
      );

      expect(Option.getOrThrow(state.data)).toEqual(BASE_THREAD);
      expect(Option.getOrThrow(state.error)).toBe("stream failed");
      expect(yield* Ref.get(harness.retryCount)).toBe(0);

      yield* harness.replaceSession;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((yield* Ref.get(harness.subscriptionCount)) >= 2) {
          break;
        }
        yield* Effect.yieldNow;
      }
      yield* Queue.offer(
        harness.inputs,
        snapshot({
          ...BASE_THREAD,
          title: "Recovered thread",
        }),
      );
      const recovered = yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Recovered thread",
      );

      expect(Option.isNone(recovered.error)).toBe(true);
      expect(yield* Ref.get(harness.subscriptionCount)).toBe(2);
    }),
  );

  it.effect("retries a live overflow on the same session from the last applied event", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* Queue.offer(harness.inputs, titleUpdated("Before overflow", 42));
      yield* awaitThreadState(
        harness.observed,
        (value) => Option.isSome(value.data) && value.data.value.title === "Before overflow",
      );
      yield* Queue.offer(
        harness.inputs,
        new OrchestrationGetSnapshotError({ message: "The live event buffer is full." }),
      );
      const failed = yield* awaitThreadState(harness.observed, (value) =>
        Option.isSome(value.error),
      );
      expect(Option.getOrThrow(failed.data).title).toBe("Before overflow");
      yield* TestClock.adjust("250 millis");
      yield* Queue.offer(harness.inputs, titleUpdated("After replay", 43));
      const recovered = yield* awaitThreadState(
        harness.observed,
        (value) => Option.isSome(value.data) && value.data.value.title === "After replay",
      );
      expect(Option.isNone(recovered.error)).toBe(true);
      expect(yield* Ref.get(harness.lastSubscribeAfterSequence)).toBe(42);
      expect(yield* Ref.get(harness.subscriptionCount)).toBe(2);
      expect(yield* Ref.get(harness.retryCount)).toBe(0);
    }),
  );

  it.effect("recovers from a transient domain failure without replacing the session", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* Queue.offer(harness.inputs, new Error("thread not found yet"));

      const failed = yield* awaitThreadState(harness.observed, (value) =>
        Option.isSome(value.error),
      );
      expect(Option.getOrThrow(failed.error)).toBe("thread not found yet");
      expect(yield* Ref.get(harness.subscriptionCount)).toBe(1);

      yield* TestClock.adjust("250 millis");
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((yield* Ref.get(harness.subscriptionCount)) >= 2) {
          break;
        }
        yield* Effect.yieldNow;
      }
      yield* Queue.offer(
        harness.inputs,
        snapshot({
          ...BASE_THREAD,
          title: "Materialized thread",
        }),
      );

      const recovered = yield* awaitThreadState(
        harness.observed,
        (value) =>
          value.status === "live" &&
          Option.isSome(value.data) &&
          value.data.value.title === "Materialized thread",
      );

      expect(Option.isNone(recovered.error)).toBe(true);
      expect(yield* Ref.get(harness.subscriptionCount)).toBe(2);
      expect(yield* Ref.get(harness.retryCount)).toBe(0);
    }),
  );

  it.effect("does not overwrite a live snapshot when the supervisor becomes ready", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ cached: BASE_THREAD });
      yield* SubscriptionRef.set(harness.supervisorState, {
        desired: true,
        network: "online",
        phase: "connecting",
        stage: "synchronizing",
        attempt: 1,
        generation: 0,
        lastFailure: null,
        retryAt: null,
      });
      yield* Queue.offer(harness.inputs, snapshot(BASE_THREAD));
      yield* awaitThreadState(harness.observed, (value) => value.status === "live");

      yield* SubscriptionRef.set(harness.supervisorState, {
        desired: true,
        network: "online",
        phase: "connected",
        stage: null,
        attempt: 1,
        generation: 1,
        lastFailure: null,
        retryAt: null,
      });
      for (let index = 0; index < 10; index += 1) {
        yield* Effect.yieldNow;
      }

      expect((yield* Ref.get(harness.latest)).status).toBe("live");
    }),
  );
});
