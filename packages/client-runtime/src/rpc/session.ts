import { type ServerConfig, type ServerConfigStreamEvent, WS_METHODS } from "@notcodex/contracts";
import { expandServerConfigEvent, serverConfigSnapshotDigest } from "@notcodex/shared/serverConfig";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as RpcClient from "effect/unstable/rpc/RpcClient";
import * as RpcSerialization from "effect/unstable/rpc/RpcSerialization";
import * as Socket from "effect/unstable/socket/Socket";

import { EnvironmentCacheStore, loadCachedServerConfig } from "../platform/persistence.ts";
import { environmentMismatchError } from "../connection/errors.ts";
import {
  applyServerConfigProjection,
  type ServerConfigProjection,
} from "../state/serverConfigProjection.ts";
import { ClientPresentation } from "../platform/capabilities.ts";
import { makeWsRpcProtocolClient, type WsRpcProtocolClient } from "./protocol.ts";
import type { ConnectionAttemptError, PreparedConnection } from "../connection/model.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError as ConnectionTransientErrorClass,
} from "../connection/model.ts";

const SOCKET_OPEN_TIMEOUT = "15 seconds";

export interface RpcSession {
  /** Available once ready has validated the initial configuration. */
  readonly environment?: ServerConfig["environment"] | undefined;
  readonly client: WsRpcProtocolClient;
  readonly configEvents: Stream.Stream<ServerConfigStreamEvent>;
  readonly initialConfig: Effect.Effect<ServerConfig, ConnectionAttemptError>;
  readonly ready: Effect.Effect<void, ConnectionAttemptError>;
  readonly probe: Effect.Effect<void, ConnectionAttemptError>;
  readonly closed: Effect.Effect<never, ConnectionAttemptError>;
}

export class RpcSessionFactory extends Context.Service<
  RpcSessionFactory,
  {
    readonly connect: (
      connection: PreparedConnection,
    ) => Effect.Effect<RpcSession, ConnectionAttemptError, Scope.Scope>;
  }
>()("@notcodex/client-runtime/rpc/session/RpcSessionFactory") {}

type InitialConfigError = Effect.Error<
  ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverGetConfig]>
>;
type ProbeError = Effect.Error<ReturnType<WsRpcProtocolClient[typeof WS_METHODS.serverProbe]>>;

function mapSessionRpcError(error: InitialConfigError | ProbeError): ConnectionAttemptError {
  switch (error._tag) {
    case "EnvironmentAuthorizationError":
      return new ConnectionBlockedError({
        reason: "permission",
        detail: error.message,
      });
    case "KeybindingsConfigParseError":
    case "ServerSettingsError":
      return new ConnectionTransientErrorClass({
        reason: "remote-unavailable",
        detail: error.message,
      });
    case "RpcClientError":
      return new ConnectionTransientErrorClass({
        reason: "transport",
        detail: error.message,
      });
  }
}

interface ConfigUpdate {
  readonly revision: number;
  readonly projection: ServerConfigProjection;
}

// A subscriber can join late or lose events from the bounded buffer.
// Reconstruct its full state at the gap before delivering further deltas.
function configEvents(updates: PubSub.PubSub<ConfigUpdate>) {
  return Stream.fromPubSub(updates).pipe(
    Stream.mapAccum(
      () => 0,
      (previous, { revision, projection }): [number, ServerConfigStreamEvent[]] => [
        revision,
        [
          previous !== 0 && revision === previous + 1
            ? projection.latestEvent
            : { version: 1, type: "snapshot", config: projection.config },
        ],
      ],
    ),
  );
}

function openConfigStream(client: WsRpcProtocolClient, baseline: ServerConfig | undefined) {
  const subscribe = client[WS_METHODS.subscribeServerConfig];
  // Resolve against this subscription's own state, even if the UI has not
  // subscribed yet. An unusable delta gets one retry with a full snapshot.
  const open = (compact: boolean): Stream.Stream<ServerConfigProjection, ConnectionAttemptError> =>
    Stream.suspend(() => {
      let current = Option.none<ServerConfigProjection>();
      let retry = false;
      const input = compact
        ? {
            providerStatusDeltas: true,
            checkStampDeltas: true,
            ...(baseline ? { knownConfigDigest: serverConfigSnapshotDigest(baseline) } : {}),
          }
        : {};
      const events = subscribe(input).pipe(
        Stream.mapError(mapSessionRpcError),
        Stream.map((wire) => {
          const event = expandServerConfigEvent(
            wire,
            Option.getOrUndefined(current)?.config,
            compact ? baseline : undefined,
          );
          if (event) {
            current = applyServerConfigProjection(current, event);
            if (Option.isSome(current)) return current.value;
          }
          retry = compact;
          return undefined;
        }),
        Stream.takeWhile((event): event is ServerConfigProjection => event !== undefined),
      );
      return Stream.concat(
        events,
        Stream.suspend(() => (retry ? open(false) : Stream.empty)),
      );
    });
  return open(true);
}

export const make = Effect.gen(function* () {
  const cache = yield* Effect.serviceOption(EnvironmentCacheStore);
  const { origin } = yield* ClientPresentation;
  const webSocketConstructor = yield* Socket.WebSocketConstructor;

  const connect = Effect.fnUntraced(function* (connection: PreparedConnection) {
    yield* Effect.annotateCurrentSpan({
      "connection.environment.id": connection.environmentId,
    });

    const connected = yield* Deferred.make<void>();
    const disconnected = yield* Deferred.make<never, ConnectionAttemptError>();
    // Read in parallel with socket setup. A failed or stalled cache is a miss.
    const cachedConfig = yield* Option.match(cache, {
      onNone: () => Effect.succeed(Option.none<ServerConfig>()),
      onSome: (store) => loadCachedServerConfig(store, connection.environmentId),
    }).pipe(Effect.forkScoped({ startImmediately: true }));
    const hooks = RpcClient.ConnectionHooks.of({
      onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
      onDisconnect: Deferred.isDone(connected).pipe(
        Effect.flatMap((wasConnected) =>
          Deferred.fail(
            disconnected,
            new ConnectionTransientErrorClass({
              reason: "transport",
              detail: wasConnected
                ? `${connection.label} disconnected.`
                : `${connection.label} could not establish a WebSocket connection.`,
            }),
          ),
        ),
        Effect.asVoid,
      ),
    });
    const url = new URL(connection.socketUrl);
    url.searchParams.delete("clientSurface");
    url.searchParams.delete("clientAppVersion");
    if (origin?.surface) url.searchParams.set("clientSurface", origin.surface);
    if (origin?.appVersion) url.searchParams.set("clientAppVersion", origin.appVersion);
    const socketLayer = Socket.layerWebSocket(url.toString(), {
      openTimeout: SOCKET_OPEN_TIMEOUT,
    }).pipe(Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)));
    const protocolLayer = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          socketLayer,
          RpcSerialization.layerJson,
          Layer.succeed(RpcClient.ConnectionHooks, hooks),
        ),
      ),
    );
    const protocolContext = yield* Layer.build(protocolLayer).pipe(
      Effect.withSpan("environment.websocket.connect"),
    );
    const client = yield* makeWsRpcProtocolClient.pipe(Effect.provide(protocolContext));
    let environment: ServerConfig["environment"] | undefined;
    const first = yield* Deferred.make<ServerConfig>();
    const updates = yield* PubSub.sliding<ConfigUpdate>({ capacity: 64, replay: 1 });
    const ended = new ConnectionTransientErrorClass({
      reason: "remote-unavailable",
      detail: `${connection.label} config subscription ended.`,
    });
    let revision = 0;
    const source = Effect.gen(function* () {
      yield* Deferred.await(connected);
      const baseline = Option.getOrUndefined(yield* Fiber.join(cachedConfig));
      yield* openConfigStream(client, baseline).pipe(
        Stream.runForEach((projection) =>
          Effect.gen(function* () {
            const descriptor = projection.config.environment;
            if (descriptor.environmentId !== connection.environmentId) {
              return yield* environmentMismatchError({
                expected: connection.environmentId,
                actual: descriptor.environmentId,
              });
            }
            yield* PubSub.publish(updates, { revision: ++revision, projection });
            if (revision === 1) {
              environment = descriptor;
              yield* Deferred.succeed(first, projection.config);
            }
          }),
        ),
      );
    });
    yield* source.pipe(
      Effect.onExit((exit) =>
        Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
          ? Deferred.failCause(disconnected, exit.cause)
          : Deferred.fail(disconnected, ended),
      ),
      Effect.forkScoped,
    );
    const closed = Deferred.await(disconnected);
    const initialConfig = Deferred.await(first).pipe(
      Effect.raceFirst(closed),
      Effect.withSpan("environment.initialSync"),
    );
    const probe = initialConfig.pipe(
      Effect.flatMap((config) =>
        (config.environment.capabilities.connectionProbe === true
          ? client[WS_METHODS.serverProbe]({})
          : client[WS_METHODS.serverGetConfig]({})
        ).pipe(Effect.mapError(mapSessionRpcError)),
      ),
      Effect.asVoid,
      Effect.withSpan("clientRuntime.connection.rpcSession.probe"),
    );

    return {
      client,
      get environment() {
        return environment;
      },
      configEvents: configEvents(updates).pipe(Stream.interruptWhen(Effect.exit(closed))),
      initialConfig,
      ready: Effect.asVoid(initialConfig),
      probe,
      closed,
    } satisfies RpcSession;
  });

  return RpcSessionFactory.of({ connect });
});

export const layer = Layer.effect(RpcSessionFactory, make);
