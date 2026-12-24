import {
  EnvironmentId,
  ThreadId,
  ORCHESTRATION_WS_METHODS,
  OrchestrationGetSnapshotError,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationShellSnapshot,
  type OrchestrationShellResumable,
  type OrchestrationShellStreamItem,
  type OrchestrationSubscribeShellInput,
} from "@notcodex/contracts";
import { holdThreadPage } from "./idleThreadPages.ts";
import { ThreadSnapshotLoader } from "./threadSnapshotHttp.ts";
import { finished, running, page } from "./threadShellFixture.test-helpers.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as ConnectionWakeups from "../connection/wakeups.ts";
import type { CachedShellSnapshot, ShellCacheOrigin } from "../platform/orchestrationCache.ts";
import * as Persistence from "../platform/persistence.ts";
import * as RpcSession from "../rpc/session.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { makeEnvironmentShellState, ShellSnapshotLoader } from "./shell.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: TARGET.wsBaseUrl,
  httpAuthorization: null,
  target: TARGET,
};

const LIVE_SHELL_SNAPSHOT: OrchestrationShellSnapshot = {
  snapshotSequence: 1,
  projects: [],
  threads: [],
  updatedAt: "2026-06-06T00:00:00.000Z",
};

function session(client: WsRpcProtocolClient): RpcSession.RpcSession {
  return {
    client,
    configEvents: Stream.never,
    initialConfig: Effect.never,
    ready: Effect.void,
    probe: Effect.void,
    closed: Effect.never,
  };
}

const savedOrigin = { serverVersion: "1.0.0", databaseMigration: 86, snapshotAt: 0 };
const held = {
  ...LIVE_SHELL_SNAPSHOT,
  snapshotSequence: 42,
  eventLogId: "saved",
  projectIdentities: "saved-projects",
};
const refreshed = {
  ...held,
  snapshotSequence: 5,
  eventLogId: "restored",
  projectIdentities: "other-projects",
};
const readySession = (client: WsRpcProtocolClient) => ({
  ...session(client),
  environment: {
    environmentId: TARGET.environmentId,
    label: TARGET.label,
    serverVersion: "1.0.0",
    databaseMigration: 86,
    platform: { os: "darwin" as const, arch: "arm64" as const },
    capabilities: { repositoryIdentity: true },
  },
});

const makeCachedShell = Effect.fn("Test.makeCachedShell")(function* (
  cached: CachedShellSnapshot | undefined,
  http: Option.Option<OrchestrationShellSnapshot | OrchestrationShellResumable> = Option.some(
    refreshed,
  ),
  opening?: "relay" | "direct",
  pages?: {
    readonly enabled: boolean;
    readonly save: Persistence.EnvironmentCacheStore["Service"]["saveThread"];
  },
) {
  const inputs = yield* Queue.unbounded<OrchestrationSubscribeShellInput>();
  const writes = yield* Queue.unbounded<{
    snapshot: OrchestrationShellSnapshot;
    origin: ShellCacheOrigin | undefined;
  }>();
  const events = yield* Queue.unbounded<OrchestrationShellStreamItem>();
  const client = {
    [ORCHESTRATION_WS_METHODS.subscribeShell]: (input: OrchestrationSubscribeShellInput) =>
      Stream.unwrap(
        Queue.offer(inputs, input).pipe(
          Effect.as(
            Stream.fromQueue(events).pipe(
              Stream.takeUntil((item) => item.kind === "snapshot-required"),
            ),
          ),
        ),
      ),
  } as unknown as WsRpcProtocolClient;
  const ready = readySession(client);
  if (pages)
    ready.initialConfig = Effect.succeed({ threadSnapshotPagination: pages.enabled } as never);
  const target =
    opening === "relay"
      ? new RelayConnectionTarget({ environmentId: TARGET.environmentId, label: TARGET.label })
      : TARGET;
  const active = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    opening ? Option.none() : Option.some(ready),
  );
  const shellSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
    opening === "direct" ? Option.some(ready) : Option.none(),
  );
  const connection = { ...PREPARED, target, descriptor: ready.environment };
  const prepared = yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
    Option.some(connection),
  );
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: active,
    ...(opening ? { shellSession } : {}),
    prepared,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const cache = Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeed(Option.fromUndefinedOr(cached)),
    saveShell: (_id, snapshot, origin) =>
      Queue.offer(writes, { snapshot, origin }).pipe(Effect.asVoid),
    loadThread: () => Effect.succeedNone,
    saveThread: pages?.save ?? (() => Effect.void),
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const calls = yield* Ref.make(0);
  const cursors = yield* Queue.unbounded<unknown>();
  const shell = yield* makeEnvironmentShellState().pipe(
    Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    Effect.provideService(Persistence.EnvironmentCacheStore, cache),
    Effect.provideService(ShellSnapshotLoader, {
      load: (_connection, resume) =>
        Ref.update(calls, (n) => n + 1).pipe(
          Effect.andThen(Queue.offer(cursors, resume)),
          Effect.as(http),
        ),
    }),
  );
  return {
    supervisor,
    confirm: (migration = 86) =>
      Effect.gen(function* () {
        ready.environment = { ...ready.environment, databaseMigration: migration };
        yield* SubscriptionRef.set(active, Option.some(ready));
        if (opening === "relay") yield* SubscriptionRef.set(shellSession, Option.some(ready));
      }),
    cancel: SubscriptionRef.set(shellSession, Option.none()),
    shell: SubscriptionRef.get(shell),
    pending: Queue.size(inputs),
    reconnect: () => SubscriptionRef.set(active, Option.some(readySession(client))),
    next: Queue.take(inputs),
    calls: Ref.get(calls),
    cursor: Queue.take(cursors),
    writes,
    send: (item: OrchestrationShellStreamItem) => Queue.offer(events, item),
    stateAt: (sequence: number) =>
      SubscriptionRef.changes(shell).pipe(
        Stream.filter(
          (state) => Option.getOrUndefined(state.snapshot)?.snapshotSequence === sequence,
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      ),
  };
});

const warmShell = Effect.fn("Test.warmShell")(function* (enabled = true) {
  const requests = yield* Queue.unbounded<unknown>();
  const replies = yield* Queue.unbounded<Option.Option<OrchestrationThreadDetailSnapshot>>();
  const saved = yield* Queue.unbounded<unknown>();
  const h = yield* makeCachedShell(
    { ...held, origin: savedOrigin, threads: [running] },
    Option.none(),
    undefined,
    {
      enabled,
      save: (environmentId, snapshot, guard) =>
        Queue.offer(saved, { environmentId, snapshot, wanted: guard?.() }).pipe(Effect.asVoid),
    },
  ).pipe(
    Effect.provideService(ThreadSnapshotLoader, {
      load: (_, id, window) =>
        Queue.offer(requests, { id, window }).pipe(Effect.andThen(Queue.take(replies))),
    }),
  );
  yield* h.next;
  yield* h.send({ kind: "thread-upserted", thread: finished, sequence: 43 });
  yield* h.stateAt(43);
  return {
    ...h,
    requests,
    replies,
    saved,
    sync: Effect.gen(function* () {
      yield* h.send({ kind: "synchronized", eventLogId: "saved", sequence: 45 });
      yield* h.stateAt(45);
      yield* TestClock.adjust("1 second");
    }),
  };
});

describe("idle pages during shell synchronization", () => {
  it.effect("waits for replay and reads a bounded page without subscribing to the thread", () =>
    Effect.gen(function* () {
      const h = yield* warmShell();
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.size(h.requests)).toBe(0);
      yield* h.sync;
      expect(yield* Queue.poll(h.requests)).toEqual(
        Option.some({ id: finished.id, window: { turnLimit: 10 } }),
      );
      yield* Queue.offer(h.replies, Option.some(page));
      expect(yield* Queue.take(h.saved)).toEqual({
        environmentId: TARGET.environmentId,
        snapshot: page,
        wanted: true,
      });
      yield* h.send({
        kind: "thread.patched",
        threadId: finished.id,
        sequence: 63,
        patch: { title: "Renamed" },
      });
      yield* h.stateAt(63);
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.size(h.requests)).toBe(0);
    }),
  );
  it.effect("loads one page at a time and continues after a missing page", () =>
    Effect.gen(function* () {
      const h = yield* warmShell();
      const next = {
        ...finished,
        id: ThreadId.make("next"),
        latestTurn: { ...finished.latestTurn, completedAt: "2026-05-01T00:00:00.000Z" },
      };
      yield* h.send({ kind: "thread-upserted", sequence: 44, thread: next });
      yield* h.stateAt(44);
      yield* h.sync;
      expect(yield* Queue.size(h.requests)).toBe(1);
      expect(yield* Queue.take(h.requests)).toMatchObject({ id: next.id });
      yield* Queue.offer(h.replies, Option.none());
      expect(yield* Queue.take(h.requests)).toMatchObject({ id: finished.id });
      yield* Queue.offer(h.replies, Option.some(page));
      expect(yield* Queue.take(h.saved)).toMatchObject({ wanted: true });
    }),
  );
  for (const condition of ["reader", "legacy"] as const) {
    it.effect(`does not fetch a background page for ${condition}`, () =>
      Effect.gen(function* () {
        const h = yield* warmShell(condition !== "legacy");
        if (condition === "reader") yield* holdThreadPage(h.supervisor, finished.id);
        yield* h.sync;
        expect(yield* Queue.size(h.requests)).toBe(0);
      }),
    );
  }
  for (const race of [
    "reader",
    "session",
    "deleted",
    "restarted",
    "wrong log",
    "old page",
    "missing",
    "unpaged",
  ] as const) {
    it.effect(`ignores a late background response after ${race}`, () =>
      Effect.gen(function* () {
        const h = yield* warmShell();
        yield* h.sync;
        expect(yield* Queue.size(h.requests)).toBe(1);
        if (race === "reader") yield* Effect.scoped(holdThreadPage(h.supervisor, finished.id));
        if (race === "session") yield* h.reconnect();
        if (race === "deleted" || race === "restarted") {
          yield* h.send(
            race === "deleted"
              ? { kind: "thread-removed", threadId: finished.id, sequence: 46 }
              : { kind: "thread-upserted", thread: running, sequence: 46 },
          );
          yield* h.stateAt(46);
        }
        const reply =
          race === "wrong log"
            ? { ...page, eventLogId: "other" }
            : race === "old page"
              ? { ...page, snapshotSequence: 40, page: { ...page.page, snapshotSequence: 40 } }
              : race === "unpaged"
                ? { thread: page.thread, snapshotSequence: 60, eventLogId: "saved" }
                : page;
        yield* Queue.offer(h.replies, race === "missing" ? Option.none() : Option.some(reply));
        yield* TestClock.adjust("1 second");
        expect(yield* Queue.size(h.saved)).toBe(0);
      }),
    );
  }
});

describe("environment shell synchronization", () => {
  it.effect(
    "requests a cold list on the opening socket and holds it until config is verified",
    () =>
      Effect.gen(function* () {
        const h = yield* makeCachedShell(undefined, Option.none(), "direct");
        const first = yield* h.next;
        expect(first.afterSequence).toBeUndefined();
        expect(first.requestCompletionMarker).toBe(true);
        yield* h.send({ kind: "snapshot", snapshot: refreshed });
        yield* h.send({ kind: "synchronized", eventLogId: "restored", sequence: 7 });
        yield* TestClock.adjust("1 second");
        expect(Option.isNone((yield* h.shell).snapshot)).toBe(true);
        expect(yield* Queue.size(h.writes)).toBe(0);
        yield* h.confirm();
        expect((yield* h.stateAt(7)).status).toBe("live");
        expect(yield* h.pending).toBe(0);
        expect(yield* h.calls).toBe(0);
      }),
  );

  for (const first of ["config", "replay"] as const) {
    it.effect(`discards a speculative cursor across an upgrade when ${first} wins the race`, () =>
      Effect.gen(function* () {
        const h = yield* makeCachedShell(
          { ...held, origin: savedOrigin },
          Option.some(refreshed),
          "direct",
        );
        expect((yield* h.next).afterSequence).toBe(42);
        if (first === "config") yield* h.confirm(87);
        yield* h.send({ kind: "synchronized", eventLogId: "saved", sequence: 70 });
        if (first === "replay") {
          yield* TestClock.adjust("1 second");
          expect((yield* h.shell).status).toBe("synchronizing");
          yield* h.confirm(87);
        }
        expect((yield* h.next).afterSequence).toBe(5);
        expect(yield* h.calls).toBe(1);
        yield* h.send({ kind: "synchronized", sequence: 6, eventLogId: "restored" });
        expect((yield* h.stateAt(6)).status).toBe("live");
        yield* TestClock.adjust("1 second");
        const saved = yield* Queue.take(h.writes);
        expect(saved.snapshot.eventLogId).toBe("restored");
        expect(saved.origin?.databaseMigration).toBe(87);
      }),
    );
  }

  it.effect("keeps an abandoned connection from publishing or saving its buffered rows", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell({ ...held, origin: savedOrigin }, Option.none(), "direct");
      yield* h.next;
      yield* h.send({ kind: "snapshot", snapshot: refreshed });
      yield* h.send({ kind: "synchronized", sequence: 6, eventLogId: "restored" });
      yield* TestClock.adjust("1 second");
      yield* h.cancel;
      yield* TestClock.adjust("1 second");
      expect(Option.getOrThrow((yield* h.shell).snapshot)).toEqual(held);
      expect(yield* Queue.size(h.writes)).toBe(0);
    }),
  );

  it.effect("rechecks a small relay resume reply against the socket log and repositories", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell(
        { ...held, origin: savedOrigin },
        Option.some({ resumable: true }),
        "relay",
      );
      expect(yield* h.cursor).toEqual({ eventLogId: "saved", resumeFrom: 42 });
      yield* h.confirm();
      expect(yield* h.next).toMatchObject({
        afterSequence: 42,
        eventLogId: "saved",
        knownProjectIdentities: "saved-projects",
        requestCompletionMarker: true,
      });
      expect(yield* h.calls).toBe(1);
    }),
  );

  it.effect("takes the restored relay list instead of sending a rejected cursor again", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell(
        { ...held, origin: savedOrigin },
        Option.some(refreshed),
        "relay",
      );
      expect(yield* h.cursor).toEqual({ eventLogId: "saved", resumeFrom: 42 });
      yield* TestClock.adjust("1 second");
      yield* h.confirm();
      const request = yield* h.next;
      expect(request).toMatchObject({ afterSequence: 5, eventLogId: "restored" });
      expect(request.httpSnapshotFallback).toBeUndefined();
      expect(yield* h.calls).toBe(1);
    }),
  );

  it.effect("shares one relay HTTP list across preparation and the ready socket", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell(undefined, Option.some(refreshed), "relay");
      yield* TestClock.adjust("10 millis");
      expect(yield* h.calls).toBe(1);
      expect(yield* h.pending).toBe(0);
      expect(Option.isNone((yield* h.shell).snapshot)).toBe(true);
      yield* h.confirm();
      expect((yield* h.next).afterSequence).toBe(5);
      expect(yield* h.calls).toBe(1);
    }),
  );

  it.effect("resumes saved rows across sockets and only publishes a verified cursor as live", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell({ ...held, origin: savedOrigin });
      expect(yield* h.next).toMatchObject({
        eventLogId: "saved",
        afterSequence: 42,
        knownProjectIdentities: "saved-projects",
        httpSnapshotFallback: true,
        requestCompletionMarker: true,
      });
      expect(yield* h.calls).toBe(0);
      yield* h.send({ kind: "cursor", sequence: 45 });
      expect((yield* h.stateAt(45)).status).toBe("synchronizing");
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.size(h.writes)).toBe(0);
      yield* h.send({ kind: "synchronized", sequence: 47, eventLogId: "next" });
      expect((yield* h.stateAt(47)).status).toBe("live");
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.take(h.writes)).toEqual({
        snapshot: { ...held, snapshotSequence: 47, eventLogId: "next" },
        origin: savedOrigin,
      });
      yield* h.reconnect();
      expect(yield* h.next).toMatchObject({
        eventLogId: "next",
        afterSequence: 47,
        httpSnapshotFallback: true,
      });
      expect(yield* h.calls).toBe(0);
      yield* h.send({ kind: "synchronized", sequence: 48, eventLogId: "next" });
      expect((yield* h.stateAt(48)).status).toBe("live");
      yield* TestClock.adjust("12 hours");
      yield* h.reconnect();
      expect((yield* h.next).afterSequence).toBe(5);
      expect(yield* h.calls).toBe(1);
    }),
  );

  it.effect(
    "reloads a refused cache over HTTP exactly once and accepts a lower restored cursor",
    () =>
      Effect.gen(function* () {
        const h = yield* makeCachedShell({ ...held, origin: savedOrigin });
        expect((yield* h.next).httpSnapshotFallback).toBe(true);
        yield* h.send({ kind: "snapshot-required" });
        const retry = yield* h.next;
        expect(retry).toMatchObject({
          afterSequence: 5,
          eventLogId: "restored",
          requestCompletionMarker: true,
        });
        expect(retry.httpSnapshotFallback).toBeUndefined();
        expect(retry.knownProjectIdentities).toBeUndefined();
        expect(yield* h.calls).toBe(1);
        expect((yield* h.stateAt(5)).status).toBe("synchronizing");
        yield* h.send({ kind: "synchronized", sequence: 7, eventLogId: "restored" });
        expect((yield* h.stateAt(7)).status).toBe("live");
        yield* h.reconnect();
        expect(yield* h.next).toMatchObject({
          afterSequence: 7,
          knownProjectIdentities: "other-projects",
          httpSnapshotFallback: true,
        });
        expect(yield* h.calls).toBe(1);
      }),
  );

  it.effect("requests a full socket snapshot if a refused cache cannot reload over HTTP", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell({ ...held, origin: savedOrigin }, Option.none());
      yield* h.next;
      yield* h.send({ kind: "snapshot-required" });
      const retry = yield* h.next;
      expect(retry.afterSequence).toBeUndefined();
      expect(retry.httpSnapshotFallback).toBeUndefined();
      expect(retry.requestCompletionMarker).toBe(true);
      yield* h.send({ kind: "snapshot", snapshot: refreshed });
      yield* h.send({ kind: "synchronized", sequence: 6, eventLogId: "restored" });
      expect((yield* h.stateAt(6)).status).toBe("live");
      expect(yield* h.calls).toBe(1);
    }),
  );

  it.effect("ignores an HTTP snapshot without a log id when the server requires completion", () =>
    Effect.gen(function* () {
      const h = yield* makeCachedShell(held, Option.some(LIVE_SHELL_SNAPSHOT));
      const input = yield* h.next;
      expect(input.afterSequence).toBeUndefined();
      expect(input.requestCompletionMarker).toBe(true);
      yield* h.send({ kind: "snapshot", snapshot: refreshed });
      yield* h.send({ kind: "synchronized", sequence: 6, eventLogId: "restored" });
      expect((yield* h.stateAt(6)).status).toBe("live");
    }),
  );

  for (const [reason, snapshot] of [
    ["old format", held],
    ["different server version", { ...held, origin: { ...savedOrigin, serverVersion: "older" } }],
    ["different migration", { ...held, origin: { ...savedOrigin, databaseMigration: 85 } }],
    ["future timestamp", { ...held, origin: { ...savedOrigin, snapshotAt: 1 } }],
    [
      "missing event log",
      { ...LIVE_SHELL_SNAPSHOT, projectIdentities: "saved-projects", origin: savedOrigin },
    ],
    [
      "missing repository identities",
      { ...LIVE_SHELL_SNAPSHOT, eventLogId: "saved", origin: savedOrigin },
    ],
  ] as const) {
    it.effect(`reloads unverified cache rows with ${reason}`, () =>
      Effect.gen(function* () {
        const h = yield* makeCachedShell(snapshot);
        const input = yield* h.next;
        expect(input.afterSequence).toBe(5);
        expect(input.httpSnapshotFallback).toBeUndefined();
        expect(yield* h.calls).toBe(1);
      }),
    );
  }
  it.effect("publishes live state before persistence and preserves it when ready", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationShellStreamItem>();
      const client = {
        [ORCHESTRATION_WS_METHODS.subscribeShell]: () => Stream.fromQueue(events),
      } as unknown as WsRpcProtocolClient;
      const supervisorState = yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE);
      const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
        Option.some(session(client)),
      );
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: supervisorState,
        session: activeSession,
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeed(Option.none()),
        saveShell: () => Effect.never,
        loadThread: () => Effect.succeed(Option.none()),
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeed(Option.none()),
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeed(Option.none()),
        saveVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      // Cold cache with no HTTP snapshot available → falls back to the
      // socket-embedded snapshot.
      const snapshotLoader = ShellSnapshotLoader.of({
        load: () => Effect.succeed(Option.none()),
      });
      const shellState = yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(ShellSnapshotLoader, snapshotLoader),
      );

      yield* SubscriptionRef.set(supervisorState, {
        desired: true,
        network: "online",
        phase: "connecting",
        stage: "synchronizing",
        attempt: 1,
        generation: 0,
        lastFailure: null,
        retryAt: null,
      });
      yield* Queue.offer(events, {
        kind: "snapshot",
        snapshot: LIVE_SHELL_SNAPSHOT,
      });
      yield* SubscriptionRef.changes(shellState).pipe(
        Stream.filter((state) => state.status === "live"),
        Stream.runHead,
      );

      yield* SubscriptionRef.set(supervisorState, {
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

      const state = yield* SubscriptionRef.get(shellState);
      expect(state.status).toBe("live");
      expect(Option.getOrThrow(state.snapshot)).toEqual(LIVE_SHELL_SNAPSHOT);
    }),
  );

  it.effect("requests a full socket snapshot when a new session cannot refresh HTTP", () =>
    Effect.gen(function* () {
      const cachedSnapshot: OrchestrationShellSnapshot = {
        snapshotSequence: 5,
        projects: [],
        threads: [],
        updatedAt: "2026-06-06T00:00:00.000Z",
      };
      const events = yield* Queue.unbounded<
        OrchestrationShellStreamItem | OrchestrationGetSnapshotError
      >();
      const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
      const subscribeInputs = yield* Queue.unbounded<{ readonly afterSequence?: number }>();
      const loaderCalls = yield* Ref.make(0);
      const client = {
        [ORCHESTRATION_WS_METHODS.subscribeShell]: (input: { readonly afterSequence?: number }) =>
          Stream.unwrap(
            Queue.offer(subscribeInputs, input).pipe(
              Effect.as(
                Stream.fromQueue(events).pipe(
                  Stream.mapEffect((item) =>
                    "kind" in item ? Effect.succeed(item) : Effect.fail(item),
                  ),
                ),
              ),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const supervisorState = yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE);
      const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
        Option.some(session(client)),
      );
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: supervisorState,
        session: activeSession,
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeed(Option.some(cachedSnapshot)),
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeed(Option.none()),
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeed(Option.none()),
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeed(Option.none()),
        saveVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      const snapshotLoader = ShellSnapshotLoader.of({
        load: () => Ref.update(loaderCalls, (count) => count + 1).pipe(Effect.as(Option.none())),
      });
      const shellState = yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(ShellSnapshotLoader, snapshotLoader),
        Effect.provideService(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.fromQueue(wakeups) }),
        ),
      );

      const initialInput = yield* Queue.take(subscribeInputs);
      expect(initialInput.afterSequence).toBeUndefined();
      expect(yield* Ref.get(loaderCalls)).toBe(1);
      expect(Option.getOrThrow((yield* SubscriptionRef.get(shellState)).snapshot)).toEqual(
        cachedSnapshot,
      );

      const resetSnapshot = { ...cachedSnapshot, snapshotSequence: 9, threads: [] };
      yield* Queue.offer(events, { kind: "snapshot", snapshot: resetSnapshot });
      yield* SubscriptionRef.changes(shellState).pipe(
        Stream.filter(
          (value) => Option.isSome(value.snapshot) && value.snapshot.value.snapshotSequence === 9,
        ),
        Stream.runHead,
      );

      // A foreground resubscription on the same session uses the authoritative
      // in-memory cursor and does not repeat the HTTP load.
      yield* Queue.offer(wakeups, "application-active");
      const resumedInput = yield* Queue.take(subscribeInputs);
      expect(resumedInput.afterSequence).toBe(9);
      expect(yield* Ref.get(loaderCalls)).toBe(1);

      // A buffer overflow must reuse the socket and the same authoritative cursor.
      yield* Queue.offer(
        events,
        new OrchestrationGetSnapshotError({ message: "The live event buffer is full." }),
      );
      yield* SubscriptionRef.changes(shellState).pipe(
        Stream.filter((value) => Option.isSome(value.error)),
        Stream.runHead,
      );
      yield* TestClock.adjust("250 millis");
      expect(yield* Queue.take(subscribeInputs)).toEqual({
        afterSequence: 9,
        acceptShellDeltas: true,
        compactShell: true,
        compactIds: true,
      });
      expect(yield* Ref.get(loaderCalls)).toBe(1);
      yield* Queue.offer(events, {
        kind: "thread.patched",
        threadId: ThreadId.make("missing"),
        sequence: 10,
        patch: { title: "unknown" },
      });
      expect(yield* Queue.take(subscribeInputs)).toEqual({});
      yield* Queue.offer(events, { kind: "cursor", sequence: 11 });
      yield* Queue.offer(events, {
        kind: "snapshot",
        snapshot: { ...resetSnapshot, snapshotSequence: 12, eventLogId: "first" },
      });
      yield* SubscriptionRef.changes(shellState).pipe(
        Stream.filter(
          (value) => Option.isSome(value.snapshot) && value.snapshot.value.snapshotSequence === 12,
        ),
        Stream.runHead,
      );
      yield* Queue.offer(wakeups, "application-active");
      expect(yield* Queue.take(subscribeInputs)).toEqual({
        afterSequence: 12,
        eventLogId: "first",
        requestCompletionMarker: true,
        acceptShellDeltas: true,
        compactShell: true,
        compactIds: true,
      });
      yield* Queue.offer(events, { kind: "synchronized", sequence: 17, eventLogId: "new" });
      yield* SubscriptionRef.changes(shellState).pipe(
        Stream.filter((value) => Option.getOrUndefined(value.snapshot)?.eventLogId === "new"),
        Stream.runHead,
      );
      yield* Queue.offer(wakeups, "application-active");
      expect(yield* Queue.take(subscribeInputs)).toMatchObject({
        afterSequence: 17,
        eventLogId: "new",
      });
    }),
  );

  it.effect("refreshes HTTP when the active RPC session is replaced", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<OrchestrationShellStreamItem>();
      const subscribeInputs = yield* Queue.unbounded<number | undefined>();
      const loaderCalls = yield* Ref.make(0);
      const client = {
        [ORCHESTRATION_WS_METHODS.subscribeShell]: (input: { readonly afterSequence?: number }) =>
          Stream.unwrap(
            Queue.offer(subscribeInputs, input.afterSequence).pipe(
              Effect.as(Stream.fromQueue(events)),
            ),
          ),
      } as unknown as WsRpcProtocolClient;
      const supervisorState = yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE);
      const activeSession = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(
        Option.some(session(client)),
      );
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: TARGET,
        state: supervisorState,
        session: activeSession,
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      const cache = Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeed(Option.none()),
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeed(Option.none()),
        saveThread: () => Effect.void,
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeed(Option.none()),
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeed(Option.none()),
        saveVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      });
      const snapshotLoader = ShellSnapshotLoader.of({
        load: () =>
          Ref.modify(loaderCalls, (count) => {
            const sequence = count === 0 ? 10 : 20;
            return [
              Option.some({ ...LIVE_SHELL_SNAPSHOT, snapshotSequence: sequence }),
              count + 1,
            ] as const;
          }),
      });
      yield* makeEnvironmentShellState().pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.provideService(Persistence.EnvironmentCacheStore, cache),
        Effect.provideService(ShellSnapshotLoader, snapshotLoader),
      );

      expect(yield* Queue.take(subscribeInputs)).toBe(10);
      yield* SubscriptionRef.set(activeSession, Option.some(session(client)));
      expect(yield* Queue.take(subscribeInputs)).toBe(20);

      expect(yield* Ref.get(loaderCalls)).toBe(2);
    }),
  );
});
