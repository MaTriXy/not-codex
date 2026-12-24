import {
  ORCHESTRATION_WS_METHODS,
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamItem,
  type ServerConfig,
} from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/unstable/reactivity";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { connectionProjectionPhase, type PreparedConnection } from "../connection/model.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import * as ConnectionWakeups from "../connection/wakeups.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type { CachedShellSnapshot, ShellCacheOrigin } from "../platform/orchestrationCache.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { requireReplayCompletion } from "./replayCompletion.ts";
import { subscribeDynamic } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { makePreparedSnapshot, sameSnapshotSource } from "./preparedSnapshot.ts";
import { ShellSnapshotLoader } from "./shellSnapshotHttp.ts";
import { makeIdleThreadPageSaver } from "./idleThreadPages.ts";
import { applyShellStreamEvent } from "./shellReducer.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { followStreamInEnvironment } from "./runtime.ts";

export type EnvironmentShellStatus = "empty" | "cached" | "synchronizing" | "live";

export interface EnvironmentShellState {
  readonly snapshot: Option.Option<OrchestrationShellSnapshot>;
  readonly status: EnvironmentShellStatus;
  readonly error: Option.Option<string>;
}

const EMPTY_SHELL_STATE: EnvironmentShellState = {
  snapshot: Option.none(),
  status: "empty",
  error: Option.none(),
};

function shellStatusForSnapshot(
  snapshot: Option.Option<OrchestrationShellSnapshot>,
): EnvironmentShellStatus {
  return Option.isSome(snapshot) ? "cached" : "empty";
}

const SHELL_SYNCHRONIZATION_ERROR_MESSAGE = "Could not synchronize environment data.";

const CACHE_RESUME_MAX_AGE_MILLIS = 12 * 60 * 60 * 1000;

function shellIdentity(
  environment: ExecutionEnvironmentDescriptor | undefined,
  environmentId: EnvironmentId,
) {
  if (environment?.environmentId !== environmentId || environment.databaseMigration === undefined)
    return;
  return {
    serverVersion: environment.serverVersion,
    databaseMigration: environment.databaseMigration,
  };
}

function canResumeFrom(
  origin: ShellCacheOrigin | undefined,
  identity: ReturnType<typeof shellIdentity>,
  now: number,
) {
  if (!origin || !identity) return false;
  const age = now - origin.snapshotAt;
  return (
    age >= 0 &&
    age < CACHE_RESUME_MAX_AGE_MILLIS &&
    origin.serverVersion === identity.serverVersion &&
    origin.databaseMigration === identity.databaseMigration
  );
}

export const makeEnvironmentShellState = Effect.fn("EnvironmentShellState.make")(function* () {
  const supervisor = yield* EnvironmentSupervisor;
  const cache = yield* EnvironmentCacheStore;
  const snapshotLoader = yield* ShellSnapshotLoader;
  const wakeups = yield* Effect.serviceOption(ConnectionWakeups.ConnectionWakeups);
  const environmentId = supervisor.target.environmentId;
  const cached = yield* cache.loadShell(environmentId).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not load cached environment shell.").pipe(
        Effect.annotateLogs({
          environmentId,
          ...safeErrorLogAttributes(error),
        }),
        Effect.as(Option.none<CachedShellSnapshot>()),
      ),
    ),
  );
  const origin = yield* Ref.make(Option.getOrUndefined(cached)?.origin);
  const cachedSnapshot = Option.map(cached, ({ origin: _origin, ...snapshot }) => snapshot);
  const awaitingCompletion = yield* Ref.make(false);
  const state = yield* SubscriptionRef.make<EnvironmentShellState>({
    snapshot: cachedSnapshot,
    status: shellStatusForSnapshot(cachedSnapshot),
    error: Option.none(),
  });
  const lastAuthoritativeSession = yield* Ref.make<RpcSession | null>(null);
  const activeSubscriptionSession = yield* Ref.make<RpcSession | null>(null);
  const refresh = yield* Queue.sliding<void>(1);
  const needsSnapshot = yield* Ref.make(false);
  // Queue the origin with its rows. A new connection can change the origin
  // before the debounced write of the previous session runs.
  interface PendingSave {
    readonly snapshot: OrchestrationShellSnapshot;
    readonly origin: ShellCacheOrigin | undefined;
  }
  const persistence = yield* Queue.sliding<PendingSave>(1);
  const saveIdlePages = yield* makeIdleThreadPageSaver(
    Option.getOrUndefined(cachedSnapshot),
    () => {
      const current = SubscriptionRef.getUnsafe(state);
      return current.status === "live" ? Option.getOrUndefined(current.snapshot) : undefined;
    },
  );
  const save = (snapshot: OrchestrationShellSnapshot) =>
    Ref.get(origin).pipe(
      Effect.flatMap((current) => Queue.offer(persistence, { snapshot, origin: current })),
      Effect.andThen(() => saveIdlePages(snapshot)),
    );
  const persist = Effect.fn("EnvironmentShellState.persist")(function* (pending: PendingSave) {
    yield* cache.saveShell(environmentId, pending.snapshot, pending.origin).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not persist environment shell cache.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(error),
          }),
        ),
      ),
    );
  });

  yield* Stream.fromQueue(persistence).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(persist),
    Effect.forkScoped,
  );

  const setDisconnected = SubscriptionRef.update(state, (current) => ({
    ...current,
    status: shellStatusForSnapshot(current.snapshot),
  }));
  const setSynchronizing = SubscriptionRef.update(state, (current) => ({
    ...current,
    status: "synchronizing" as const,
    error: Option.none(),
  }));
  const setReady = SubscriptionRef.update(state, (current) =>
    current.status === "live"
      ? current
      : {
          ...current,
          status: "synchronizing" as const,
          error: Option.none(),
        },
  );
  const setStreamError = (error: unknown) =>
    Effect.logWarning("Could not synchronize the environment shell.").pipe(
      Effect.annotateLogs({
        environmentId,
        ...safeErrorLogAttributes(error),
      }),
      Effect.andThen(
        SubscriptionRef.update(state, (current) => ({
          ...current,
          status: shellStatusForSnapshot(current.snapshot),
          error: Option.some(SHELL_SYNCHRONIZATION_ERROR_MESSAGE),
        })),
      ),
    );

  const applyItem = Effect.fn("EnvironmentShellState.applyItem")(function* (
    item: OrchestrationShellStreamItem,
  ) {
    const current = yield* SubscriptionRef.get(state);
    if (item.kind !== "snapshot" && (yield* Ref.get(needsSnapshot))) return;
    if (item.kind === "snapshot-required") {
      // The next attempt must load HTTP. A cursor obtained from that request
      // never asks for another refusal, even if the log rolls over again.
      yield* Ref.set(origin, undefined);
      yield* Ref.set(lastAuthoritativeSession, null);
      yield* setSynchronizing;
      yield* Queue.offer(refresh, undefined);
      return;
    }
    if (item.kind === "synchronized") {
      if (Option.isNone(current.snapshot)) return;
      const snapshot = {
        ...current.snapshot.value,
        eventLogId: item.eventLogId,
        snapshotSequence: item.sequence,
      };
      yield* SubscriptionRef.set(state, {
        snapshot: Option.some(snapshot),
        status: "live",
        error: Option.none(),
      });
      yield* Ref.set(awaitingCompletion, false);
      yield* Ref.set(lastAuthoritativeSession, yield* Ref.get(activeSubscriptionSession));
      yield* save(snapshot);
      return;
    }
    const nextSnapshot =
      item.kind === "snapshot"
        ? item.snapshot
        : Option.match(current.snapshot, {
            onNone: () => null,
            onSome: (snapshot) =>
              item.sequence > snapshot.snapshotSequence
                ? applyShellStreamEvent(snapshot, item)
                : snapshot,
          });
    if (
      item.kind === "thread.patched" &&
      (nextSnapshot === null || nextSnapshot.snapshotSequence < item.sequence)
    ) {
      yield* Ref.set(needsSnapshot, true);
      yield* Ref.set(origin, undefined);
      yield* Ref.set(lastAuthoritativeSession, null);
      yield* setSynchronizing;
      yield* Queue.offer(refresh, undefined);
      return;
    }
    if (nextSnapshot === null) {
      return;
    }

    if (item.kind === "snapshot") {
      yield* Ref.set(needsSnapshot, false);
      const session = yield* Ref.get(activeSubscriptionSession);
      const identity = shellIdentity(session?.environment, environmentId);
      yield* Ref.set(
        origin,
        identity && item.snapshot.eventLogId && item.snapshot.projectIdentities
          ? { ...identity, snapshotAt: yield* Clock.currentTimeMillis }
          : undefined,
      );
      yield* Ref.set(lastAuthoritativeSession, session);
    } else if (item.kind === "project-upserted" || item.kind === "project-removed") {
      // The server's digest describes exactly the original project rows.
      yield* Ref.set(origin, undefined);
    }

    const waiting = yield* Ref.get(awaitingCompletion);
    yield* SubscriptionRef.set(state, {
      snapshot: Option.some(nextSnapshot),
      status: waiting ? "synchronizing" : "live",
      error: Option.none(),
    });
    if (!waiting) yield* save(nextSnapshot);
  });

  const claimEarlyShell = yield* makePreparedSnapshot(
    supervisor,
    (prepared) => Effect.succeed(prepared.target._tag === "RelayConnectionTarget"),
    Effect.fnUntraced(function* (prepared) {
      const held = Option.getOrUndefined((yield* SubscriptionRef.get(state)).snapshot);
      const identity = shellIdentity(prepared.descriptor, environmentId);
      const resume =
        held?.eventLogId &&
        held.projectIdentities &&
        canResumeFrom(yield* Ref.get(origin), identity, yield* Clock.currentTimeMillis)
          ? { resumeFrom: held.snapshotSequence, eventLogId: held.eventLogId }
          : undefined;
      return yield* snapshotLoader.load(prepared, resume);
    }),
  );

  const foregroundResubscriptions = Option.match(wakeups, {
    onNone: () => Stream.never,
    onSome: (service) =>
      service.changes.pipe(Stream.filter(ConnectionWakeups.shouldResubscribeAfterWakeup)),
  });

  let openingConnection: PreparedConnection | undefined;
  yield* Effect.forkScoped(
    subscribeDynamic(
      ORCHESTRATION_WS_METHODS.subscribeShell,
      Effect.fn("EnvironmentShellState.makeSubscribeInput")(function* (session) {
        yield* Ref.set(activeSubscriptionSession, session);
        yield* setSynchronizing;
        const opening =
          Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) !== session;
        const prepared = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.prepared));
        openingConnection = opening ? prepared : undefined;
        const identity = shellIdentity(
          openingConnection?.descriptor ?? session.environment,
          environmentId,
        );
        yield* Ref.set(awaitingCompletion, identity !== undefined);
        const marker = identity ? { requestCompletionMarker: true } : {};
        // A patch arrived without its row. Start with a complete socket snapshot.
        if (yield* Ref.get(needsSnapshot)) return marker;

        let current = yield* SubscriptionRef.get(state);
        const held = Option.getOrUndefined(current.snapshot);
        const eligible =
          held?.eventLogId !== undefined &&
          held.projectIdentities !== undefined &&
          canResumeFrom(yield* Ref.get(origin), identity, yield* Clock.currentTimeMillis);
        const early =
          prepared && !opening ? yield* claimEarlyShell(prepared, session, eligible) : undefined;
        const earlyAnswer = early && Option.getOrUndefined(early);
        const reusable = eligible && (!earlyAnswer || "resumable" in earlyAnswer);
        // Older servers can resume in memory on the same connection only.
        let canResume =
          reusable || (!identity && (yield* Ref.get(lastAuthoritativeSession)) === session);
        // Direct sockets can fetch a complete list or validate held rows in
        // parallel with config. No opening response can update the cache yet.
        if (opening && !canResume) {
          return { acceptShellDeltas: true, compactShell: true, compactIds: true, ...marker };
        }
        if (!canResume || Option.isNone(current.snapshot)) {
          const connection = yield* SubscriptionRef.get(supervisor.prepared).pipe(
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () =>
                  SubscriptionRef.changes(supervisor.prepared).pipe(
                    Stream.filter(Option.isSome),
                    Stream.map((value) => value.value),
                    Stream.runHead,
                    Effect.map(Option.getOrThrow),
                  ),
              }),
            ),
          );
          const httpSnapshot =
            early && connection === prepared && !(earlyAnswer && "resumable" in earlyAnswer)
              ? early
              : yield* snapshotLoader.load(connection);
          if (
            Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) !== session ||
            Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared)) !== connection
          )
            return marker;
          if (
            Option.isSome(httpSnapshot) &&
            !("resumable" in httpSnapshot.value) &&
            (!identity || httpSnapshot.value.eventLogId !== undefined)
          ) {
            yield* applyItem({ kind: "snapshot", snapshot: httpSnapshot.value }).pipe(
              Effect.uninterruptible,
            );
            canResume = true;
            current = yield* SubscriptionRef.get(state);
          }
        }

        // If the authoritative refresh failed, omit the cached cursor so the
        // socket fallback sends a complete snapshot for this new session.
        if (!canResume || Option.isNone(current.snapshot)) {
          return { acceptShellDeltas: true, compactShell: true, compactIds: true, ...marker };
        }
        const { eventLogId } = current.snapshot.value;
        if (eventLogId === undefined)
          yield* SubscriptionRef.update(state, (value) => ({
            ...value,
            status: "live" as const,
            error: Option.none(),
          }));
        return {
          acceptShellDeltas: true,
          compactShell: true,
          compactIds: true,
          afterSequence: current.snapshot.value.snapshotSequence,
          ...(reusable
            ? {
                httpSnapshotFallback: true as const,
                knownProjectIdentities: held.projectIdentities,
              }
            : {}),
          ...(eventLogId === undefined ? {} : { eventLogId, requestCompletionMarker: true }),
        };
      }),
      {
        includeOpeningSession: true,
        // Apply inside the switched subscription so buffered items from an old
        // connection cannot mutate a replacement session's snapshot or origin.
        prepareStream: (stream, input, session) => {
          // Capture the descriptor used to choose this cursor. Config can
          // win the race with the first response, even across a server upgrade.
          let planned = openingConnection;
          return requireReplayCompletion(stream, input).pipe(
            Stream.takeWhileEffect((item) =>
              Effect.gen(function* () {
                if (planned) {
                  // Keep backpressure on the first item until the supervisor
                  // publishes the authenticated session or cancels this stream.
                  yield* SubscriptionRef.changes(supervisor.session).pipe(
                    Stream.filter(Option.isSome),
                    Stream.runHead,
                  );
                  if (Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) !== session)
                    return false;
                  const sameSource =
                    planned === Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared)) &&
                    sameSnapshotSource(planned.descriptor, session.environment);
                  const expired =
                    input.httpSnapshotFallback &&
                    !canResumeFrom(
                      yield* Ref.get(origin),
                      shellIdentity(session.environment, environmentId),
                      yield* Clock.currentTimeMillis,
                    );
                  if (!sameSource || expired) {
                    yield* Ref.set(origin, undefined);
                    yield* Queue.offer(refresh, undefined);
                    return false;
                  }
                  planned = undefined;
                }
                if (Option.getOrNull(yield* SubscriptionRef.get(supervisor.session)) !== session)
                  return false;
                yield* applyItem(item).pipe(Effect.uninterruptible);
                return true;
              }),
            ),
          );
        },
        onExpectedFailure: (cause) => setStreamError(Cause.squash(cause)),
        retryExpectedFailureAfter: "250 millis",
        resubscribe: Stream.merge(foregroundResubscriptions, Stream.fromQueue(refresh)),
      },
    ).pipe(Stream.runDrain),
  );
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

  return state;
});

export function shellStateChanges(environmentId: EnvironmentId) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(makeEnvironmentShellState().pipe(Effect.map(SubscriptionRef.changes))),
  );
}

export interface EnvironmentShellSummary {
  readonly hasSnapshot: boolean;
  readonly hasSynchronizingShell: boolean;
  readonly hasCachedShell: boolean;
  readonly hasLiveShell: boolean;
  readonly firstError: string | null;
  readonly latestSnapshotUpdatedAt: string | null;
}

const EMPTY_ENVIRONMENT_SHELL_SUMMARY: EnvironmentShellSummary = Object.freeze({
  hasSnapshot: false,
  hasSynchronizingShell: false,
  hasCachedShell: false,
  hasLiveShell: false,
  firstError: null,
  latestSnapshotUpdatedAt: null,
});

const EMPTY_SERVER_CONFIGS: ReadonlyMap<EnvironmentId, ServerConfig> = new Map();

function shellSummariesEqual(
  left: EnvironmentShellSummary,
  right: EnvironmentShellSummary,
): boolean {
  return (
    left.hasSnapshot === right.hasSnapshot &&
    left.hasSynchronizingShell === right.hasSynchronizingShell &&
    left.hasCachedShell === right.hasCachedShell &&
    left.hasLiveShell === right.hasLiveShell &&
    left.firstError === right.firstError &&
    left.latestSnapshotUpdatedAt === right.latestSnapshotUpdatedAt
  );
}

function mapsEqual<K, V>(left: ReadonlyMap<K, V>, right: ReadonlyMap<K, V>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [key, value] of left) {
    if (right.get(key) !== value) {
      return false;
    }
  }
  return true;
}

export function createEnvironmentShellSummaryAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
}) {
  let previousSummary = EMPTY_ENVIRONMENT_SHELL_SUMMARY;
  return Atom.make((get) => {
    let hasSnapshot = false;
    let hasSynchronizingShell = false;
    let hasCachedShell = false;
    let hasLiveShell = false;
    let firstError: string | null = null;
    let latestSnapshotUpdatedAt: string | null = null;

    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      const state = get(input.shellStateValueAtom(environmentId));
      hasSynchronizingShell ||= state.status === "synchronizing";
      hasCachedShell ||= state.status === "cached";
      hasLiveShell ||= state.status === "live";
      if (firstError === null) {
        firstError = Option.getOrNull(state.error);
      }
      if (Option.isNone(state.snapshot)) {
        continue;
      }
      hasSnapshot = true;
      const updatedAt = state.snapshot.value.updatedAt;
      if (latestSnapshotUpdatedAt === null || updatedAt > latestSnapshotUpdatedAt) {
        latestSnapshotUpdatedAt = updatedAt;
      }
    }

    const next: EnvironmentShellSummary = {
      hasSnapshot,
      hasSynchronizingShell,
      hasCachedShell,
      hasLiveShell,
      firstError,
      latestSnapshotUpdatedAt,
    };
    if (shellSummariesEqual(previousSummary, next)) {
      return previousSummary;
    }
    previousSummary = next;
    return previousSummary;
  }).pipe(Atom.withLabel("environment-shell-summary"));
}

export function createEnvironmentServerConfigsAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
}) {
  let previousServerConfigs = EMPTY_SERVER_CONFIGS;
  return Atom.make((get) => {
    const next = new Map<EnvironmentId, ServerConfig>();
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      const config = get(input.serverConfigValueAtom(environmentId));
      if (config !== null) {
        next.set(environmentId, config);
      }
    }
    if (mapsEqual(previousServerConfigs, next)) {
      return previousServerConfigs;
    }
    previousServerConfigs = next;
    return previousServerConfigs;
  }).pipe(Atom.withLabel("environment-server-configs"));
}

export function createEnvironmentShellAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | EnvironmentCacheStore | ShellSnapshotLoader | R,
    E
  >,
) {
  const stateAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(shellStateChanges(environmentId), {
      initialValue: EMPTY_SHELL_STATE,
    }),
  );

  const stateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      Option.getOrElse(AsyncResult.value(get(stateAtom(environmentId))), () => EMPTY_SHELL_STATE),
    ).pipe(Atom.withLabel(`environment-shell-state-value:${environmentId}`)),
  );

  return {
    stateAtom,
    stateValueAtom,
  };
}

export * from "./models.ts";
export * from "./shellCommands.ts";
export * from "./shellReducer.ts";
export * from "./shellSnapshotHttp.ts";
export * from "./snapshots.ts";
