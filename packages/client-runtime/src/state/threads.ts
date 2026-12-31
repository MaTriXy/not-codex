import { isScratchProjectId, isWindowsAbsolutePath } from "@notcodex/shared/path";
import type { EnvironmentProject, EnvironmentThreadShell } from "./shell.ts";
import {
  isSteeringProvider,
  steerBlockReason,
  type SteerBlock,
} from "@notcodex/shared/waitingRuns";
import type {
  ControlQueueInput,
  MoveThreadWorkspaceInput,
  RepairProjectWorkspaceInput,
} from "../operations/commands.ts";
import {
  ORCHESTRATION_WS_METHODS,
  MAX_STREAMING_MESSAGES,
  type EnvironmentId as EnvironmentIdType,
  type RunId,
  type OrchestrationThread,
  type OrchestrationThreadDetailPage,
  type OrchestrationThreadDetailSnapshot,
  type OrchestrationThreadStreamItem,
  type ThreadId as ThreadIdType,
} from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, type AtomRegistry } from "effect/unstable/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionProjectionPhase } from "../connection/model.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { makePreparedSnapshot } from "./preparedSnapshot.ts";
import { requireReplayCompletion } from "./replayCompletion.ts";
import { subscribeDynamic } from "../rpc/client.ts";
import { ThreadSnapshotLoader, type ThreadSnapshotWindow } from "./threadSnapshotHttp.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { applyThreadDetailEvent, applyThreadTextDelta } from "./threadReducer.ts";
import {
  holdThreadPage,
  shouldPersistThread,
  INITIAL_THREAD_USER_TURN_LIMIT,
} from "./idleThreadPages.ts";
import { THREAD_STATE_IDLE_TTL_MS } from "./threadRetention.ts";
import { followStreamInEnvironment } from "./runtime.ts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadPageState,
  type EnvironmentThreadState,
  type EnvironmentThreadStatus,
} from "./threadState.ts";

function statusWithoutLiveData(data: Option.Option<OrchestrationThread>): EnvironmentThreadStatus {
  return Option.isSome(data) ? "cached" : "empty";
}

export { INITIAL_THREAD_USER_TURN_LIMIT };
export const OLDER_THREAD_PAGE_USER_TURN_LIMIT = 20;

function pageStateFromSnapshot(
  page: OrchestrationThreadDetailPage | undefined,
): Option.Option<EnvironmentThreadPageState> {
  return page === undefined
    ? Option.none()
    : Option.some({
        beforeCursor: page.beforeCursor,
        hasMore: page.hasMore,
        loadingOlder: false,
      });
}

interface ThreadOlderTurnRequestRegistry {
  readonly register: (key: string, handler: () => void) => () => void;
  readonly request: (key: string) => boolean;
}

function makeThreadOlderTurnRequestRegistry(): ThreadOlderTurnRequestRegistry {
  const handlers = new Map<string, () => void>();
  return {
    register: (key, handler) => {
      handlers.set(key, handler);
      return () => {
        if (handlers.get(key) === handler) handlers.delete(key);
      };
    },
    request: (key) => {
      const handler = handlers.get(key);
      if (handler === undefined) return false;
      handler();
      return true;
    },
  };
}

const defaultOlderTurnRequestRegistry = makeThreadOlderTurnRequestRegistry();

export class ThreadOlderTurnRequests extends Context.Reference<ThreadOlderTurnRequestRegistry>(
  "@notcodex/client-runtime/state/threads/ThreadOlderTurnRequests",
  { defaultValue: () => defaultOlderTurnRequestRegistry },
) {}

export function requestOlderThreadTurns(
  environmentId: EnvironmentIdType,
  threadId: ThreadIdType,
): boolean {
  return defaultOlderTurnRequestRegistry.request(threadKey({ environmentId, threadId }));
}

function formatThreadError(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : "Could not synchronize the thread.";
}

export const makeEnvironmentThreadState = Effect.fn("EnvironmentThreadState.make")(function* (
  threadId: ThreadIdType,
) {
  const supervisor = yield* EnvironmentSupervisor;
  const cache = yield* EnvironmentCacheStore;
  const snapshotLoader = yield* ThreadSnapshotLoader;
  const environmentId = supervisor.target.environmentId;
  yield* holdThreadPage(supervisor, threadId);
  const cached = yield* cache.loadThread(environmentId, threadId).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not load cached thread.").pipe(
        Effect.annotateLogs({
          environmentId,
          threadId,
          error: error.message,
        }),
        Effect.as(Option.none<OrchestrationThreadDetailSnapshot>()),
      ),
    ),
  );
  const cachedThread = Option.map(cached, (snapshot) => snapshot.thread);
  const state = yield* SubscriptionRef.make<EnvironmentThreadState>({
    data: cachedThread,
    status: statusWithoutLiveData(cachedThread),
    error: Option.none(),
    page: Option.flatMap(cached, (snapshot) => pageStateFromSnapshot(snapshot.page)),
  });
  // Seed the resume cursor from the cached snapshot so a warm cache can catch up
  // via `afterSequence` instead of re-downloading the full thread body.
  const lastSequence = yield* SubscriptionRef.make(
    Option.match(cached, { onNone: () => 0, onSome: (snapshot) => snapshot.snapshotSequence }),
  );
  let eventLogId = Option.getOrUndefined(cached)?.eventLogId;
  const reload = yield* Queue.sliding<void>(1);
  let needsSnapshot = false;
  let awaitingReplay = false;
  const identity = () => (eventLogId === undefined ? {} : { eventLogId });
  const historyEpoch = yield* Ref.make(0);
  const applyLock = yield* Semaphore.make(1);
  const paginationSupported = yield* Ref.make(false);
  const pendingOlderPage = yield* Ref.make<{
    readonly snapshot: OrchestrationThreadDetailSnapshot;
    readonly epoch: number;
  } | null>(null);
  const persistence = yield* Queue.sliding<OrchestrationThreadDetailSnapshot>(1);

  const persist = Effect.fn("EnvironmentThreadState.persist")(function* (
    snapshot: OrchestrationThreadDetailSnapshot,
  ) {
    yield* cache.saveThread(environmentId, snapshot).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not persist the thread cache.").pipe(
          Effect.annotateLogs({
            environmentId,
            threadId,
            error: error.message,
          }),
        ),
      ),
    );
  });

  const persistQueuedSnapshotIfCurrent = Effect.fn(
    "EnvironmentThreadState.persistQueuedSnapshotIfCurrent",
  )(function* (snapshot: OrchestrationThreadDetailSnapshot) {
    // Active updates intentionally do not enter the queue, so they cannot reset
    // a debounce that was started by the preceding ready-state update. Re-read
    // the authoritative in-memory state at flush time, but retain the queued
    // body/cursor pair so the persisted snapshot can never claim a sequence
    // that its body does not contain.
    const current = yield* SubscriptionRef.get(state);
    yield* Option.match(current.data, {
      onNone: () => Effect.void,
      onSome: (thread) =>
        thread === snapshot.thread && shouldPersistThread(thread) ? persist(snapshot) : Effect.void,
    });
  });

  yield* Stream.fromQueue(persistence).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(persistQueuedSnapshotIfCurrent),
    Effect.forkScoped,
  );

  const setSynchronizing = SubscriptionRef.update(state, (current) => ({
    ...current,
    status: "synchronizing" as const,
    error: Option.none(),
  }));
  const setReady = SubscriptionRef.update(state, (current) =>
    current.status === "live" || current.status === "deleted"
      ? current
      : {
          ...current,
          status: "synchronizing" as const,
          error: Option.none(),
        },
  );
  const setDisconnected = Effect.gen(function* () {
    yield* Ref.set(paginationSupported, false);
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      status: current.status === "deleted" ? current.status : statusWithoutLiveData(current.data),
    }));
  });
  const setStreamError = (cause: Cause.Cause<unknown>) =>
    SubscriptionRef.update(state, (current) => ({
      ...current,
      status: current.status === "deleted" ? current.status : statusWithoutLiveData(current.data),
      error: Option.some(formatThreadError(cause)),
    }));

  const setThread = Effect.fn("EnvironmentThreadState.setThread")(function* (
    thread: OrchestrationThread,
    page: Option.Option<EnvironmentThreadPageState> | "keep",
  ) {
    yield* SubscriptionRef.update(state, (current) => ({
      data: Option.some(thread),
      status: awaitingReplay ? ("synchronizing" as const) : ("live" as const),
      error: Option.none(),
      page: page === "keep" ? current.page : page,
    }));
    // Active threads can update many times per second and retain large tool
    // payloads. The server remains the source of truth while a turn is active;
    // persist once it settles so cache encoding stays off the streaming path.
    if (!awaitingReplay && shouldPersistThread(thread)) {
      const snapshotSequence = yield* SubscriptionRef.get(lastSequence);
      const currentPage = yield* SubscriptionRef.get(state).pipe(Effect.map((value) => value.page));
      yield* Queue.offer(persistence, {
        snapshotSequence,
        ...identity(),
        thread,
        ...Option.match(currentPage, {
          onNone: () => ({}),
          onSome: (value) => ({
            page: {
              beforeCursor: value.beforeCursor,
              hasMore: value.hasMore,
              snapshotSequence,
            },
          }),
        }),
      });
    }
  });

  const setDeleted = Effect.fn("EnvironmentThreadState.setDeleted")(function* () {
    yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
    yield* SubscriptionRef.set(state, {
      data: Option.none(),
      status: "deleted",
      error: Option.none(),
      page: Option.none(),
    });
    yield* cache.removeThread(environmentId, threadId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not remove the cached thread.").pipe(
          Effect.annotateLogs({
            environmentId,
            threadId,
            error: error.message,
          }),
        ),
      ),
    );
  });

  const applyItemLocked = Effect.fn("EnvironmentThreadState.applyItemLocked")(function* (
    item: OrchestrationThreadStreamItem,
  ) {
    if (needsSnapshot && item.kind !== "snapshot" && item.kind !== "thread-missing") return;
    if (item.kind === "thread-missing") {
      awaitingReplay = false;
      yield* setDeleted();
      return;
    }
    if (item.kind === "synchronized") {
      awaitingReplay = false;
      const current = yield* SubscriptionRef.get(state);
      if (Option.isNone(current.data)) return;
      eventLogId = item.eventLogId;
      yield* SubscriptionRef.set(lastSequence, item.sequence);
      yield* setThread(current.data.value, "keep");
      yield* tryMergePendingOlderPage();
      return;
    }
    if (item.kind === "snapshot") {
      needsSnapshot = false;
      eventLogId = item.snapshot.eventLogId;
      yield* Ref.set(pendingOlderPage, null);
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
      yield* SubscriptionRef.set(lastSequence, item.snapshot.snapshotSequence);
      yield* setThread(item.snapshot.thread, pageStateFromSnapshot(item.snapshot.page));
      return;
    }

    const sequence = item.kind === "event" ? item.event.sequence : item.sequence;
    if (sequence <= (yield* SubscriptionRef.get(lastSequence))) return;
    const current = yield* SubscriptionRef.get(state);
    if (item.kind === "event" && Option.isNone(current.data)) {
      if (item.event.type === "thread.deleted") yield* setDeleted();
      return;
    }
    const result = Option.isNone(current.data)
      ? null
      : item.kind === "text-delta"
        ? applyThreadTextDelta(current.data.value, item)
        : applyThreadDetailEvent(current.data.value, item.event);
    if (result === null) {
      needsSnapshot = true;
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
      yield* Ref.set(pendingOlderPage, null);
      yield* setSynchronizing;
      yield* Queue.offer(reload, undefined);
      return;
    }
    yield* SubscriptionRef.set(lastSequence, sequence);
    if (item.kind === "event" && item.event.type === "thread.reverted") {
      yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
    }
    if (result.kind === "updated") {
      yield* setThread(result.thread, "keep");
    } else if (result.kind === "deleted") {
      yield* setDeleted();
    }
    yield* tryMergePendingOlderPage();
  });

  const tryMergePendingOlderPage = Effect.fn("EnvironmentThreadState.tryMergePendingOlderPage")(
    function* () {
      const pending = yield* Ref.get(pendingOlderPage);
      if (pending === null) return;
      const epochNow = yield* Ref.get(historyEpoch);
      if (epochNow !== pending.epoch || pending.snapshot.eventLogId !== eventLogId) {
        yield* Ref.set(pendingOlderPage, null);
        yield* SubscriptionRef.update(state, (value) => ({
          ...value,
          page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: false })),
        }));
        return;
      }
      const watermark = pending.snapshot.page?.threadSequence;
      const loadedSequence = yield* SubscriptionRef.get(lastSequence);
      if (watermark !== undefined && watermark > loadedSequence) return;
      yield* Ref.set(pendingOlderPage, null);
      yield* mergeOlderPage(pending.snapshot);
    },
  );

  const applyItem = Effect.fn("EnvironmentThreadState.applyItem")(function* (
    item: OrchestrationThreadStreamItem,
  ) {
    yield* applyLock.withPermits(1)(applyItemLocked(item));
  });

  const mergeOlderPage = Effect.fn("EnvironmentThreadState.mergeOlderPage")(function* (
    snapshot: OrchestrationThreadDetailSnapshot,
  ) {
    let merged: OrchestrationThread | null = null;
    yield* SubscriptionRef.update(state, (value) => {
      if (Option.isNone(value.data)) return value;
      const loaded = value.data.value;
      const older = snapshot.thread;
      const mergeById = <T extends { readonly id: string }>(
        olderRows: ReadonlyArray<T>,
        loadedRows: ReadonlyArray<T>,
      ): ReadonlyArray<T> => {
        const seen = new Set(loadedRows.map((row) => row.id));
        return [...olderRows.filter((row) => !seen.has(row.id)), ...loadedRows];
      };
      const seenCheckpoints = new Set(loaded.checkpoints.map((row) => row.turnId));
      merged = {
        ...loaded,
        messages: mergeById(older.messages, loaded.messages),
        activities: mergeById(older.activities, loaded.activities),
        proposedPlans: mergeById(older.proposedPlans, loaded.proposedPlans),
        checkpoints: [
          ...older.checkpoints.filter((row) => !seenCheckpoints.has(row.turnId)),
          ...loaded.checkpoints,
        ],
      };
      return {
        ...value,
        data: Option.some(merged),
        page: pageStateFromSnapshot(snapshot.page),
      };
    });
    if (merged !== null && shouldPersistThread(merged)) {
      const snapshotSequence = yield* SubscriptionRef.get(lastSequence);
      yield* Queue.offer(persistence, {
        snapshotSequence,
        ...identity(),
        thread: merged,
        ...(snapshot.page === undefined ? {} : { page: { ...snapshot.page, snapshotSequence } }),
      });
    }
  });

  const loadOlderTurns = Effect.fn("EnvironmentThreadState.loadOlderTurns")(function* () {
    if (awaitingReplay || !(yield* Ref.get(paginationSupported))) return;
    const current = yield* SubscriptionRef.get(state);
    const page = Option.getOrNull(current.page);
    if (page === null || page.loadingOlder || !page.hasMore || page.beforeCursor === null) return;
    const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
    if (prepared === null) return;

    const epochAtStart = yield* Ref.get(historyEpoch);
    yield* SubscriptionRef.update(state, (value) => ({
      ...value,
      page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: true })),
    }));
    const window: ThreadSnapshotWindow = {
      turnLimit: OLDER_THREAD_PAGE_USER_TURN_LIMIT,
      beforeCursor: page.beforeCursor,
    };
    const response = yield* snapshotLoader.load(prepared, threadId, window);
    yield* applyLock.withPermits(1)(
      Effect.gen(function* () {
        const epochNow = yield* Ref.get(historyEpoch);
        const loadedSequence = yield* SubscriptionRef.get(lastSequence);
        const stale =
          epochNow !== epochAtStart ||
          Option.match(response, {
            onNone: () => false,
            onSome: (snapshot) =>
              snapshot.eventLogId !== eventLogId || snapshot.snapshotSequence < loadedSequence,
          });
        if (Option.isNone(response) || stale) {
          yield* SubscriptionRef.update(state, (value) => ({
            ...value,
            page: Option.map(value.page, (existing) => ({ ...existing, loadingOlder: false })),
          }));
          return;
        }
        const watermark = response.value.page?.threadSequence;
        if (watermark !== undefined && watermark > loadedSequence) {
          yield* Ref.set(pendingOlderPage, { snapshot: response.value, epoch: epochNow });
          return;
        }
        yield* mergeOlderPage(response.value);
      }),
    );
  });

  yield* SubscriptionRef.changes(supervisor.state).pipe(
    Stream.runForEach((connectionState) => {
      switch (connectionProjectionPhase(connectionState)) {
        case "synchronizing":
          return setSynchronizing;
        case "disconnected":
          return setDisconnected;
        case "ready":
          return setReady;
      }
    }),
    Effect.forkScoped,
  );

  const initialWindow = { turnLimit: INITIAL_THREAD_USER_TURN_LIMIT };
  const claimEarlyThread = yield* makePreparedSnapshot(
    supervisor,
    () =>
      SubscriptionRef.get(state).pipe(
        Effect.map((current) => Option.isNone(current.data) && current.status !== "deleted"),
      ),
    (prepared) => snapshotLoader.load(prepared, threadId, initialWindow),
  );
  yield* setSynchronizing;
  yield* Effect.forkScoped(
    subscribeDynamic(
      ORCHESTRATION_WS_METHODS.subscribeThread,
      Effect.fn("EnvironmentThreadState.makeSubscribeInput")(function* (session) {
        const config = yield* session.initialConfig.pipe(
          Effect.orElseSucceed(() => ({
            threadSnapshotPagination: false,
            eventLogCursors: false,
            threadTextDeltas: false,
          })),
        );
        awaitingReplay = config.eventLogCursors === true;
        const supportsPagination = config.threadSnapshotPagination === true;
        yield* Ref.set(paginationSupported, supportsPagination);

        let current = yield* SubscriptionRef.get(state);
        if (!supportsPagination && Option.isSome(current.page)) {
          yield* Ref.update(historyEpoch, (epoch) => epoch + 1);
          yield* SubscriptionRef.update(state, (value) => ({
            ...value,
            data: Option.none(),
            status: value.status === "deleted" ? value.status : ("empty" as const),
            page: Option.none(),
          }));
          yield* SubscriptionRef.set(lastSequence, 0);
          current = yield* SubscriptionRef.get(state);
        }

        if (Option.isNone(current.data) && current.status !== "deleted") {
          const prepared = Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
          if (prepared !== null) {
            const early = yield* claimEarlyThread(prepared, session);
            const httpSnapshot =
              (supportsPagination && awaitingReplay ? early : undefined) ??
              (yield* snapshotLoader.load(
                prepared,
                threadId,
                supportsPagination ? initialWindow : undefined,
              ));
            if (
              Option.isSome(httpSnapshot) &&
              httpSnapshot.value.thread.id === threadId &&
              (!awaitingReplay || httpSnapshot.value.eventLogId !== undefined) &&
              Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) === session &&
              Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared)) === prepared
            ) {
              yield* applyItem({ kind: "snapshot", snapshot: httpSnapshot.value });
              current = yield* SubscriptionRef.get(state);
            }
          }
        }

        const sequence = yield* SubscriptionRef.get(lastSequence);
        const canResume =
          !needsSnapshot &&
          Option.isSome(current.data) &&
          sequence > 0 &&
          (awaitingReplay || eventLogId === undefined);
        if (awaitingReplay && current.status !== "deleted") {
          yield* setSynchronizing;
        } else if (canResume) {
          yield* SubscriptionRef.update(state, (value) => ({
            ...value,
            status: "live" as const,
            error: Option.none(),
          }));
        }
        const acceptTextDeltas = config.threadTextDeltas === true && !needsSnapshot;
        // Only the IDs and lengths cross the wire. An offset never changes
        // durable state or the replay cursor.
        const positions =
          acceptTextDeltas && canResume && Option.isSome(current.data)
            ? current.data.value.messages.filter((row) => row.streaming && row.role === "assistant")
            : [];
        const useDeltas = acceptTextDeltas && positions.length <= MAX_STREAMING_MESSAGES;
        return {
          threadId,
          acceptCompactIds: true,
          ...(useDeltas ? { acceptTextDeltas: true, acceptProviderProgressDeltas: true } : {}),
          ...(useDeltas && positions.length
            ? {
                messageOffsets: positions.map((row) => ({
                  id: row.id,
                  turnId: row.turnId,
                  offset: row.text.length,
                })),
              }
            : {}),
          ...(awaitingReplay ? { requestCompletionMarker: true } : {}),
          ...(canResume ? { afterSequence: sequence, ...identity() } : {}),
          ...(supportsPagination ? { turnLimit: INITIAL_THREAD_USER_TURN_LIMIT } : {}),
        };
      }),
      {
        resubscribe: Stream.fromQueue(reload),
        prepareStream: (stream, input, session) =>
          requireReplayCompletion(stream, input).pipe(
            Stream.tap((item) =>
              Effect.gen(function* () {
                if (Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) === session)
                  yield* applyItem(item);
              }),
            ),
          ),
        onExpectedFailure: setStreamError,
        retryExpectedFailureAfter: "250 millis",
      },
    ).pipe(Stream.runDrain),
  );

  const olderTurnRequestRegistry = yield* ThreadOlderTurnRequests;
  const olderTurnRequests = yield* Queue.sliding<void>(1);
  yield* Stream.fromQueue(olderTurnRequests).pipe(
    Stream.runForEach(() => loadOlderTurns()),
    Effect.forkScoped,
  );
  const deregister = olderTurnRequestRegistry.register(threadKey({ environmentId, threadId }), () =>
    Queue.offerUnsafe(olderTurnRequests, undefined),
  );
  yield* Effect.addFinalizer(() => Effect.sync(deregister));

  yield* Effect.addFinalizer(() =>
    Effect.all([SubscriptionRef.get(state), SubscriptionRef.get(lastSequence)]).pipe(
      Effect.flatMap(([current, snapshotSequence]) =>
        Option.match(current.data, {
          onNone: () => Effect.void,
          onSome: (thread) =>
            shouldPersistThread(thread)
              ? persist({
                  snapshotSequence,
                  ...identity(),
                  thread,
                  ...Option.match(current.page, {
                    onNone: () => ({}),
                    onSome: (page) => ({
                      page: {
                        beforeCursor: page.beforeCursor,
                        hasMore: page.hasMore,
                        snapshotSequence,
                      },
                    }),
                  }),
                })
              : Effect.void,
        }),
      ),
    ),
  );

  return state;
});

export function threadStateChanges(environmentId: EnvironmentIdType, threadId: ThreadIdType) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(makeEnvironmentThreadState(threadId).pipe(Effect.map(SubscriptionRef.changes))),
  );
}

export function createEnvironmentThreadStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | EnvironmentCacheStore | ThreadSnapshotLoader | R,
    E
  >,
) {
  const family = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    return runtime
      .atom(threadStateChanges(environmentId, threadId), {
        initialValue: EMPTY_ENVIRONMENT_THREAD_STATE,
      })
      .pipe(
        Atom.setIdleTTL(THREAD_STATE_IDLE_TTL_MS),
        Atom.withLabel(`environment-thread-state:${key}`),
      );
  });

  return {
    stateAtom: (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
      family(threadKey({ environmentId, threadId })),
  };
}

export * from "./archivedThreads.ts";
export * from "./checkpointDiff.ts";
export * from "./threadSnapshotHttp.ts";
export * from "./composerPathSearch.ts";
// An in-flight send may complete after the user has armed a new session.
// The token belongs to one send in one environment, not to a global toggle.
export const freshSessionArms = Atom.make<ReadonlyMap<string, symbol>>(new Map()).pipe(
  Atom.keepAlive,
);
export function armFreshSession(registry: AtomRegistry.AtomRegistry, key: string) {
  registry.set(freshSessionArms, new Map(registry.get(freshSessionArms)).set(key, Symbol()));
}
export function disarmFreshSession(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  token: symbol,
) {
  const current = registry.get(freshSessionArms);
  if (current.get(key) !== token) return;
  const next = new Map(current);
  next.delete(key);
  registry.set(freshSessionArms, next);
}

export * from "./threadCommands.ts";
export * from "./threadDetail.ts";
export * from "./threadReducer.ts";
export * from "./threadShell.ts";
export * from "./threadState.ts";
export type WaitingQueueControls =
  | { kind: "hold"; steerProvider?: string; hold: () => void; steer?: (queuedRunId: RunId) => void }
  | { kind: "resume"; resume: () => void; start: (runId: RunId) => void };

/** A failed preparation can exist on its own, before any later message is queued. */
export function threadDeliveryControls(
  thread:
    | Pick<
        OrchestrationThread,
        | "id"
        | "session"
        | "waitingRuns"
        | "nativeResumeRunId"
        | "resumableRunId"
        | "failedPreparationRunId"
        | "archivedAt"
      >
    | null
    | undefined,
  capabilities:
    | {
        readonly queueHold?: boolean;
        readonly promoteQueuedMessage?: boolean;
        readonly claudeActiveSteering?: boolean;
        readonly resumeInterruptedCodex?: boolean;
        readonly resumeInterruptedClaude?: boolean;
        readonly resumeInterruptedOpenCode?: boolean;
        readonly resumeUnsentRun?: boolean;
        readonly preparedRunRetry?: boolean;
      }
    | undefined,
  dispatch: (input: ControlQueueInput) => void,
  workspaceMissing = false,
) {
  const runId = thread?.failedPreparationRunId;
  const resumeLabel =
    thread?.session?.providerName === "codex" && capabilities?.resumeInterruptedCodex
      ? "Resume Codex"
      : thread?.session?.providerName === "claudeAgent" && capabilities?.resumeInterruptedClaude
        ? "Resume Claude"
        : thread?.session?.providerName === "opencode" && capabilities?.resumeInterruptedOpenCode
          ? "Resume OpenCode"
          : undefined;
  const nativeResumeRunId = thread?.nativeResumeRunId;
  const resumableRunId = thread?.resumableRunId;
  const session = thread?.session;
  const idle =
    thread &&
    !thread.archivedAt &&
    !session?.activeTurnId &&
    session?.status !== "running" &&
    session?.status !== "starting";
  return {
    waitingControls: waitingQueueControls(
      thread,
      !workspaceMissing && capabilities?.queueHold === true,
      dispatch,
      capabilities?.promoteQueuedMessage === true &&
        !thread?.archivedAt &&
        (session?.providerName !== "claudeAgent" || capabilities.claudeActiveSteering === true),
    ),
    resumeInterrupted:
      idle && !workspaceMissing && nativeResumeRunId && resumeLabel
        ? {
            label: resumeLabel,
            run: () =>
              dispatch({
                type: "run.resume",
                native: true,
                threadId: thread.id,
                runId: nativeResumeRunId,
              }),
          }
        : undefined,
    resumeUnsentRun:
      capabilities?.resumeUnsentRun && idle && resumableRunId && !workspaceMissing
        ? () => dispatch({ type: "run.resume", threadId: thread.id, runId: resumableRunId })
        : undefined,
    // Setup retry can recreate a missing worktree without sending into it.
    retryPreparation:
      capabilities?.preparedRunRetry && idle && runId
        ? () => dispatch({ type: "prepared-run.retry", threadId: thread.id, runId })
        : undefined,
  };
}

/** Both clients wait for a stopped session before offering manual delivery. */
export function waitingQueueControls(
  thread: Pick<OrchestrationThread, "id" | "session" | "waitingRuns"> | null | undefined,
  enabled: boolean,
  dispatch: (input: ControlQueueInput) => void,
  canPromote = false,
): WaitingQueueControls | undefined {
  if (!enabled || !thread?.waitingRuns?.length) return;
  const threadId = thread.id;
  const session = thread.session;
  const turnId = session?.activeTurnId;
  if (thread.waitingRuns[0]?.queueHeld) {
    if (turnId || session?.status === "running" || session?.status === "starting") return;
    return {
      kind: "resume",
      resume: () => dispatch({ type: "queue.resume", threadId }),
      start: (runId) => dispatch({ type: "queued-run.start", runId, threadId }),
    };
  }
  if (!turnId || session?.status !== "running") return;
  return {
    kind: "hold",
    ...(canPromote && isSteeringProvider(session.providerName)
      ? {
          steerProvider: session.providerName,
          steer: (queuedRunId: RunId) =>
            dispatch({
              type: "queued-message.promote-to-steer",
              threadId,
              queuedRunId,
              targetTurnId: turnId,
            }),
        }
      : {}),
    hold: () => dispatch({ type: "thread.turn.interrupt", threadId, turnId, holdQueue: true }),
  };
}

export * from "./waitingRunEdit.ts";

/** Match by message ID because delivery and display order may differ. */
export function waitingRunContent(
  runs: NonNullable<OrchestrationThread["waitingRuns"]>,
  messages: OrchestrationThread["messages"],
  provider = "codex",
) {
  const remaining = new Map(runs.map((run) => [run.messageId, run] as const));
  const result = new Map<
    string,
    {
      text: string;
      label: string;
      steerable: boolean;
      steerBlock: SteerBlock | "fresh-context" | null;
      attachments: NonNullable<OrchestrationThread["messages"][number]["attachments"]>;
    }
  >();
  for (let index = messages.length - 1; index >= 0 && remaining.size; index--) {
    const message = messages[index];
    const run = message && remaining.get(message.id);
    if (message && run) {
      remaining.delete(message.id);
      const steerBlock = run.freshContext
        ? "fresh-context"
        : steerBlockReason(provider, message.text, !!message.attachments?.length);
      result.set(message.id, {
        text: message.text,
        attachments: message.attachments ?? [],
        steerable: steerBlock === null,
        steerBlock,
        label: message.text.trim() || message.attachments?.[0]?.name || "Message",
      });
    }
  }
  return result;
}

export function waitingRunLabels(
  runs: NonNullable<OrchestrationThread["waitingRuns"]>,
  messages: OrchestrationThread["messages"],
) {
  return new Map(
    Array.from(waitingRunContent(runs, messages), ([id, content]) => [id, content.label]),
  );
}

type Destination = Pick<EnvironmentProject, "environmentId" | "workspaceRoot"> & {
  readonly id: EnvironmentProject["id"] | "";
};

export function workspaceDestinations(
  all: ReadonlyArray<Destination & Pick<EnvironmentProject, "title">>,
  environmentId: EnvironmentIdType,
  supportsScratch: boolean,
) {
  const projects = all.filter((p) => p.environmentId === environmentId);
  if (supportsScratch && !projects.some((p) => isScratchProjectId(p.id))) {
    projects.push({ id: "", title: "No project", workspaceRoot: "", environmentId });
  }
  return projects;
}

// Capture the source when the form opens. A second client may move this
// thread while the user is choosing a destination.
export function workspaceMoveInput(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId" | "projectId" | "worktreePath">,
  target: Destination | undefined,
  folder: string,
): MoveThreadWorkspaceInput | null {
  if (!target || target.environmentId !== thread.environmentId) return null;
  const custom = !target.id || isScratchProjectId(target.id) ? "" : folder.trim();
  const worktreePath = custom && custom !== target.workspaceRoot ? custom : null;
  if (thread.projectId === target.id && thread.worktreePath === worktreePath) return null;
  return {
    threadId: thread.id,
    expectedProjectId: thread.projectId,
    expectedWorktreePath: thread.worktreePath,
    projectId: target.id || null,
    worktreePath,
  };
}

export function workspaceRepairInput(
  thread: Parameters<typeof workspaceMoveInput>[0],
  target: Parameters<typeof workspaceMoveInput>[1],
  originalRoot: string | undefined,
  folder: string,
): RepairProjectWorkspaceInput | null {
  const workspaceRoot = folder.trim();
  if (
    !target ||
    !originalRoot ||
    target.workspaceRoot !== originalRoot ||
    target.environmentId !== thread.environmentId ||
    target.id !== thread.projectId ||
    thread.worktreePath !== null ||
    workspaceRoot === originalRoot ||
    !(workspaceRoot.startsWith("/") || isWindowsAbsolutePath(workspaceRoot))
  )
    return null;
  return { projectId: thread.projectId, expectedMissingWorkspaceRoot: originalRoot, workspaceRoot };
}
