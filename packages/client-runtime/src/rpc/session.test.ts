import { EnvironmentCacheStore } from "../platform/persistence.ts";
import {
  serverConfigSnapshotDigest,
  serverConfigSnapshotUnchangedEvent,
  providerStatusUpdate,
} from "@notcodex/shared/serverConfig";
import * as Option from "effect/Option";
import * as Deferred from "effect/Deferred";
import { ClientPresentation } from "../platform/capabilities.ts";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  ProviderDriverKind,
  ServerConfigWireEvent,
  EnvironmentId,
  ServerConfig,
  type ServerConfig as ServerConfigType,
  WS_METHODS,
} from "@notcodex/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Socket from "effect/unstable/socket/Socket";

import {
  ConnectionTransientError,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as RpcSession from "./session.ts";

type SocketEventType = "open" | "message" | "close" | "error";
type SocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
  readonly type: SocketEventType;
};
type SocketListener = (event: SocketEvent) => void;

class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly url: string;
  private readonly listeners = new Map<SocketEventType, Set<SocketListener>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: SocketEventType, listener: SocketListener) {
    const listeners = this.listeners.get(type) ?? new Set<SocketListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: SocketEventType, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === TestWebSocket.CLOSED) {
      return;
    }
    this.readyState = TestWebSocket.CLOSED;
    this.emit("close", { code, reason, type: "close" });
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.emit("open", { type: "open" });
  }

  serverMessage(data: string) {
    this.emit("message", { data, type: "message" });
  }

  private emit(type: SocketEventType, event: SocketEvent) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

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
  socketUrl: "wss://environment.example.test/ws?wsTicket=test",
  httpAuthorization: null,
  target: TARGET,
};

const SERVER_CONFIG: ServerConfigType = {
  environment: {
    environmentId: TARGET.environmentId,
    label: TARGET.label,
    platform: {
      os: "darwin",
      arch: "arm64",
    },
    serverVersion: "0.0.0-test",
    capabilities: {
      repositoryIdentity: true,
      connectionProbe: true,
    },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie", "bearer-access-token"],
    sessionCookieName: "notcodex_session",
  },
  cwd: "/tmp/workspace",
  keybindingsConfigPath: "/tmp/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/tmp/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
};

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.String,
  payload: Schema.Unknown,
  tag: Schema.String,
});
const decodeJson = Schema.decodeUnknownSync(Schema.UnknownFromJsonString);
const isRpcRequest = Schema.is(RpcRequest);
const isPing = Schema.is(Schema.Struct({ _tag: Schema.Literal("Ping") }));
const encodeDefect = Schema.encodeSync(Schema.Defect());
const requests = (socket: TestWebSocket) =>
  socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest);
const encodeJson = Schema.encodeUnknownSync(Schema.UnknownFromJsonString);
const encodeServerConfig = Schema.encodeSync(ServerConfig);
const ENCODED_SERVER_CONFIG = encodeServerConfig(SERVER_CONFIG);
const LEGACY_SERVER_CONFIG = {
  ...ENCODED_SERVER_CONFIG,
  environment: {
    ...ENCODED_SERVER_CONFIG.environment,
    capabilities: {
      repositoryIdentity: true,
    },
  },
};

const provider = {
  instanceId: ProviderInstanceId.make("custom-codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-11T00:00:00.000Z",
  models: [{ slug: "local", name: "Local model", isCustom: true, capabilities: null }],
  slashCommands: [{ name: "review" }],
  skills: [{ name: "review", path: "/test/review", enabled: true }],
} as const;
const base = { ...SERVER_CONFIG, providers: [provider] };
const encodeEvent = Schema.encodeSync(ServerConfigWireEvent);
const sendEvents = (socket: TestWebSocket, id: string, ...events: ServerConfigWireEvent[]) =>
  socket.serverMessage(
    encodeJson({ _tag: "Chunk", requestId: id, values: events.map((event) => encodeEvent(event)) }),
  );

const makeFactory = Effect.fn("TestRpcSessionFactory.make")(function* (
  loadServerConfig?: EnvironmentCacheStore["Service"]["loadServerConfig"],
) {
  const sockets: TestWebSocket[] = [];
  const constructorLayer = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const socket = new TestWebSocket(url);
    sockets.push(socket);
    return socket as unknown as globalThis.WebSocket;
  });
  const layer = RpcSession.layer.pipe(
    Layer.provide(constructorLayer),
    Layer.provide(
      Layer.succeed(ClientPresentation, {
        metadata: {},
        scopes: [],
        origin: { surface: "desktop", appVersion: "2.0.0" },
      }),
    ),
  );
  const build = RpcSession.RpcSessionFactory.pipe(Effect.provide(layer));
  const factory = yield* loadServerConfig
    ? build.pipe(
        Effect.provideService(
          EnvironmentCacheStore,
          EnvironmentCacheStore.of({
            loadServerConfig,
            saveServerConfig: () => Effect.void,
            loadShell: () => Effect.succeedNone,
            saveShell: () => Effect.void,
            loadThread: () => Effect.succeedNone,
            saveThread: () => Effect.void,
            removeThread: () => Effect.void,
            loadVcsRefs: () => Effect.succeedNone,
            saveVcsRefs: () => Effect.void,
            clear: () => Effect.void,
          }),
        ),
      )
    : build;
  return { factory, sockets };
});

const awaitSocket = Effect.fn("TestRpcSessionFactory.awaitSocket")(function* (
  sockets: ReadonlyArray<TestWebSocket>,
) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const socket = sockets[0];
    if (socket) {
      return socket;
    }
    yield* Effect.yieldNow;
  }
  return yield* Effect.die(new Error("Expected the RPC protocol to create a websocket."));
});

const awaitRequest = Effect.fn("TestRpcSessionFactory.awaitRequest")(function* (
  socket: TestWebSocket,
  index = 0,
) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const request = requests(socket)[index];
    if (request) {
      return request;
    }
    yield* Effect.yieldNow;
  }
  return yield* Effect.die(new Error("Expected the RPC protocol to send a request."));
});

const completeInitialConfig = Effect.fn("TestRpcSessionFactory.completeInitialConfig")(function* (
  socket: TestWebSocket,
  config: unknown = ENCODED_SERVER_CONFIG,
  payload: unknown = { providerStatusDeltas: true, checkStampDeltas: true },
) {
  const request = yield* awaitRequest(socket);
  expect(request).toMatchObject({
    _tag: "Request",
    tag: WS_METHODS.subscribeServerConfig,
    payload,
  });
  socket.serverMessage(
    encodeJson({
      _tag: "Chunk",
      requestId: request.id,
      values: [{ version: 1, type: "snapshot", config }],
    }),
  );
});

const openSession = Effect.fn("TestRpcSessionFactory.open")(function* (
  load?: EnvironmentCacheStore["Service"]["loadServerConfig"],
) {
  const { factory, sockets } = yield* makeFactory(load);
  const session = yield* factory.connect(PREPARED);
  const socket = yield* awaitSocket(sockets);
  socket.open();
  return { socket, session };
});

describe("RpcSessionFactory", () => {
  it.effect(
    "expands a verified baseline, check times and provider catalogs on one subscription",
    () =>
      Effect.gen(function* () {
        const { socket, session } = yield* openSession(() => Effect.succeedSome(base));
        const request = yield* awaitRequest(socket);
        expect(request.payload).toEqual({
          providerStatusDeltas: true,
          checkStampDeltas: true,
          knownConfigDigest: serverConfigSnapshotDigest(base),
        });
        const rechecked = { ...provider, checkedAt: "2026-04-12T00:00:00.000Z" };
        const initial = { ...base, providers: [rechecked] };
        sendEvents(socket, request.id, serverConfigSnapshotUnchangedEvent(initial));
        yield* session.ready;
        const config = yield* session.initialConfig;
        expect(config).toEqual(initial);
        expect(config.providers[0]?.models).toBe(provider.models);
        expect(session.environment).toEqual(base.environment);
        const options = { providerStatusDeltas: true, checkStampDeltas: true };
        expect(
          providerStatusUpdate(initial.providers, structuredClone(initial.providers), options),
        ).toBeUndefined();
        const stamps = providerStatusUpdate(initial.providers, [provider], options);
        expect(stamps?.type).toBe("checkStampsUpdated");
        const changed = { ...provider, enabled: false, skills: [], slashCommands: [] };
        const delta = providerStatusUpdate([provider], [changed], options);
        expect(delta?.type).toBe("providerStatusDeltas");
        expect(delta).not.toHaveProperty("payload.providers.0.models");
        const read = yield* session.configEvents.pipe(
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Effect.yieldNow;
        sendEvents(socket, request.id, stamps!, delta!);
        const events = yield* Fiber.join(read);
        expect(events[1]).toEqual({
          version: 1,
          type: "providerStatuses",
          payload: { providers: [provider] },
        });
        expect(events[2]).toEqual({
          version: 1,
          type: "providerStatuses",
          payload: { providers: [changed] },
        });
        const replay = yield* session.configEvents.pipe(Stream.runHead);
        expect(Option.getOrThrow(replay)).toEqual({
          version: 1,
          type: "snapshot",
          config: { ...base, providers: [changed] },
        });
        expect(requests(socket)).toHaveLength(1);
      }),
  );

  it.effect(
    "rebuilds reordered accounts and clears deleted providers without losing custom models",
    () =>
      Effect.gen(function* () {
        const { socket, session } = yield* openSession();
        const request = yield* awaitRequest(socket);
        const other = {
          ...provider,
          instanceId: ProviderInstanceId.make("another-account"),
          models: [],
          skills: [],
        };
        const initial = [provider, other];
        const reordered = [other, { ...provider, displayName: "Renamed" }];
        const options = { providerStatusDeltas: true, checkStampDeltas: true };
        sendEvents(socket, request.id, {
          version: 1,
          type: "snapshot",
          config: { ...base, providers: initial },
        });
        yield* session.ready;
        const reader = yield* session.configEvents.pipe(
          Stream.take(4),
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Effect.yieldNow;
        sendEvents(
          socket,
          request.id,
          providerStatusUpdate(initial, reordered, options)!,
          providerStatusUpdate(reordered, [], options)!,
          providerStatusUpdate([], initial, options)!,
        );
        const events = yield* Fiber.join(reader);
        expect(events.slice(1)).toEqual(
          [reordered, [], initial].map((providers) => ({
            version: 1,
            type: "providerStatuses",
            payload: { providers },
          })),
        );
        expect(requests(socket)).toHaveLength(1);
      }),
  );

  it.effect("retries once without compact options if a saved catalog cannot be reconstructed", () =>
    Effect.gen(function* () {
      const { socket, session } = yield* openSession(() => Effect.succeedSome(base));
      const request = yield* awaitRequest(socket);
      sendEvents(socket, request.id, { version: 1, type: "snapshotUnchanged" });
      const retry = yield* awaitRequest(socket, 1);
      expect(retry.payload).toEqual({});
      sendEvents(socket, retry.id, { version: 1, type: "snapshot", config: SERVER_CONFIG });
      yield* session.ready;
      expect(yield* session.initialConfig).toEqual(SERVER_CONFIG);
      expect(requests(socket)).toHaveLength(2);
    }),
  );

  it.effect("stops after one retry if the full stream is also unusable", () =>
    Effect.gen(function* () {
      const { socket, session } = yield* openSession(() => Effect.succeedSome(base));
      const initial = yield* awaitRequest(socket);
      sendEvents(socket, initial.id, serverConfigSnapshotUnchangedEvent(base));
      yield* session.ready;
      const missing = {
        version: 1,
        type: "checkStampsUpdated",
        payload: {
          providers: [
            { instanceId: ProviderInstanceId.make("missing"), checkedAt: provider.checkedAt },
          ],
        },
      } as const;
      sendEvents(socket, initial.id, missing);
      const retry = yield* awaitRequest(socket, 1);
      expect(retry.payload).toEqual({});
      sendEvents(socket, retry.id, missing);
      expect(yield* Effect.flip(session.closed)).toMatchObject({ reason: "remote-unavailable" });
      expect(requests(socket)).toHaveLength(2);
    }),
  );

  it.effect("never reuses a different environment or accepts its snapshot", () =>
    Effect.gen(function* () {
      const other = {
        ...base,
        environment: { ...base.environment, environmentId: EnvironmentId.make("elsewhere") },
      };
      const { socket, session } = yield* openSession(() => Effect.succeedSome(other));
      const request = yield* awaitRequest(socket);
      expect(request.payload).not.toHaveProperty("knownConfigDigest");
      sendEvents(socket, request.id, { version: 1, type: "snapshot", config: other });
      expect(yield* Effect.flip(session.ready)).toMatchObject({ reason: "configuration" });
      expect(session.environment).toBeUndefined();
    }),
  );

  it.effect("lets a stalled cache read expire without holding the connection open", () =>
    Effect.gen(function* () {
      const { socket, session } = yield* openSession(() => Effect.never);
      yield* TestClock.adjust("500 millis");
      yield* completeInitialConfig(socket);
      yield* session.ready;
      expect(requests(socket)).toHaveLength(1);
    }),
  );

  it.effect("recovers a subscriber after more changes than the shared buffer holds", () =>
    Effect.gen(function* () {
      const { socket, session } = yield* openSession();
      const request = yield* awaitRequest(socket);
      yield* completeInitialConfig(socket);
      yield* session.ready;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const slow = yield* session.configEvents.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "providerStatuses" && event.payload.providers[0]?.version === "99",
        ),
        Stream.tap((event) =>
          event.type === "snapshot"
            ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      const watcher = yield* session.configEvents.pipe(
        Stream.take(101),
        Stream.runDrain,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Effect.yieldNow;
      for (let i = 0; i < 100; i++) {
        sendEvents(socket, request.id, {
          version: 1,
          type: "providerStatuses",
          payload: { providers: [{ ...provider, version: String(i) }] },
        });
        yield* Effect.yieldNow;
      }
      yield* Fiber.join(watcher);
      yield* Deferred.succeed(release, undefined);
      const received = yield* Fiber.join(slow);
      // A buffered update can already be in flight when the reader pauses.
      // Every gap must start with a replacement snapshot.
      let version = -1;
      let replacements = 0;
      for (const event of received.slice(1)) {
        if (event.type === "snapshot") {
          const next = Number(event.config.providers[0]?.version);
          expect(next).toBeGreaterThan(version + 1);
          version = next;
          replacements++;
        } else if (event.type === "providerStatuses") {
          expect(Number(event.payload.providers[0]?.version)).toBe(++version);
        }
      }
      expect(replacements).toBe(1);
      expect(version).toBe(99);
    }),
  );

  it.effect("releases consumers and retains permission failures for the supervisor", () =>
    Effect.gen(function* () {
      const { socket, session } = yield* openSession();
      const request = yield* awaitRequest(socket);
      yield* completeInitialConfig(socket);
      yield* session.ready;
      const reader = yield* session.configEvents.pipe(Stream.runDrain, Effect.forkChild);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: request.id,
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: {
                  _tag: "EnvironmentAuthorizationError",
                  message: "rejected",
                  requiredScope: "orchestration:read",
                },
              },
            ],
          },
        }),
      );
      expect(yield* Effect.flip(session.closed)).toMatchObject({ reason: "permission" });
      yield* Fiber.join(reader);
    }),
  );

  it.effect("owns one scoped websocket attempt and exposes readiness and closure", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);

      expect(socket.url).toBe(PREPARED.socketUrl + "&clientSurface=desktop&clientAppVersion=2.0.0");
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const config = yield* session.initialConfig;
      expect(config).toEqual(SERVER_CONFIG);
      expect(requests(socket)).toHaveLength(1);

      const probeFiber = yield* Effect.forkChild(session.probe);
      const probeRequest = yield* awaitRequest(socket, 1);
      expect(probeRequest).toMatchObject({
        _tag: "Request",
        tag: WS_METHODS.serverProbe,
        payload: {},
      });
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: probeRequest.id,
          exit: {
            _tag: "Success",
            value: {},
          },
        }),
      );
      yield* Fiber.join(probeFiber);

      expect(requests(socket).map((request) => request.tag)).toEqual([
        WS_METHODS.subscribeServerConfig,
        WS_METHODS.serverProbe,
      ]);

      socket.close(1012, "service restart");
      const error = yield* Effect.flip(session.closed);

      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error).toMatchObject({
        reason: "transport",
        message: "Test environment disconnected.",
      });
      yield* Effect.yieldNow;
      expect(sockets).toHaveLength(1);
    }),
  );

  it.effect("replays current config and broadcasts updates to every subscriber", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();
        yield* completeInitialConfig(socket);
        yield* Fiber.join(readyFiber);

        const collectTwo = session.configEvents.pipe(Stream.take(2), Stream.runCollect);
        const firstSubscriber = yield* Effect.forkChild(collectTwo);
        const secondSubscriber = yield* Effect.forkChild(collectTwo);
        yield* Effect.yieldNow;

        const shortcut = {
          key: "k",
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          modKey: true,
        };
        const request = yield* awaitRequest(socket);
        socket.serverMessage(
          encodeJson({
            _tag: "Chunk",
            requestId: request.id,
            values: [
              {
                version: 1,
                type: "keybindingsUpdated",
                payload: {
                  keybindings: [{ command: "terminal.toggle", shortcut }],
                  issues: [],
                },
              },
            ],
          }),
        );

        const firstEvents = Array.from(yield* Fiber.join(firstSubscriber));
        const secondEvents = Array.from(yield* Fiber.join(secondSubscriber));
        expect(firstEvents.map((event) => event.type)).toEqual(["snapshot", "keybindingsUpdated"]);
        expect(secondEvents).toEqual(firstEvents);

        const replay = yield* session.configEvents.pipe(Stream.runHead);
        expect(replay).toMatchObject({
          _tag: "Some",
          value: {
            type: "snapshot",
            config: { keybindings: [{ command: "terminal.toggle", shortcut }] },
          },
        });
      }),
    ),
  );

  it.effect("closes the session when the config source dies", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);
        socket.open();
        yield* completeInitialConfig(socket);
        yield* Fiber.join(readyFiber);

        const closedFiber = yield* session.closed.pipe(Effect.exit, Effect.forkChild);
        socket.serverMessage(
          encodeJson({
            _tag: "Defect",
            defect: encodeDefect(new Error("config stream died")),
          }),
        );

        const closed = yield* Fiber.join(closedFiber);
        expect(Exit.isFailure(closed)).toBe(true);
        if (Exit.isFailure(closed)) {
          expect(Cause.hasDies(closed.cause)).toBe(true);
        }
      }),
    ),
  );

  it.effect("closes the websocket when the session scope is released", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* factory.connect(PREPARED);
          const readyFiber = yield* Effect.forkChild(session.ready);
          const socket = yield* awaitSocket(sockets);
          socket.open();
          yield* completeInitialConfig(socket);
          yield* Fiber.join(readyFiber);
        }),
      );

      expect(sockets[0]?.readyState).toBe(TestWebSocket.CLOSED);
    }),
  );

  it.effect("tolerates two missed pong windows before closing the session", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const closedFiber = yield* Effect.forkChild(Effect.flip(session.closed));
      const socket = yield* awaitSocket(sockets);

      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      yield* TestClock.adjust("15 seconds");
      expect(closedFiber.pollUnsafe()).toBeUndefined();
      expect(socket.sent.map((request) => decodeJson(request)).filter(isPing)).toEqual([
        { _tag: "Ping" },
        { _tag: "Ping" },
        { _tag: "Ping" },
      ]);

      yield* TestClock.adjust("5 seconds");
      const error = yield* Fiber.join(closedFiber);
      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error).toMatchObject({ reason: "transport" });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.effect("uses the legacy config RPC for probes when the server lacks the capability", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { factory, sockets } = yield* makeFactory();
        const session = yield* factory.connect(PREPARED);
        const readyFiber = yield* Effect.forkChild(session.ready);
        const socket = yield* awaitSocket(sockets);

        socket.open();
        yield* completeInitialConfig(socket, LEGACY_SERVER_CONFIG);
        yield* Fiber.join(readyFiber);

        const probeFiber = yield* Effect.forkChild(session.probe);
        const probeRequest = yield* awaitRequest(socket, 1);
        expect(probeRequest).toMatchObject({
          _tag: "Request",
          tag: WS_METHODS.serverGetConfig,
          payload: {},
        });
        socket.serverMessage(
          encodeJson({
            _tag: "Exit",
            requestId: probeRequest.id,
            exit: {
              _tag: "Success",
              value: LEGACY_SERVER_CONFIG,
            },
          }),
        );
        yield* Fiber.join(probeFiber);

        expect(requests(socket).map((request) => request.tag)).toEqual([
          WS_METHODS.subscribeServerConfig,
          WS_METHODS.serverGetConfig,
        ]);
      }),
    ),
  );

  it.effect("fails readiness when the websocket never opens", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();

      const error = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* factory.connect(PREPARED);
          const readyFiber = yield* Effect.forkChild(Effect.flip(session.ready));
          yield* awaitSocket(sockets);

          yield* TestClock.adjust("15 seconds");
          return yield* Fiber.join(readyFiber);
        }),
      );

      expect(error).toBeInstanceOf(ConnectionTransientError);
      expect(error).toMatchObject({
        reason: "transport",
        message: "Test environment could not establish a WebSocket connection.",
      });
      expect(sockets[0]?.readyState).toBe(TestWebSocket.CLOSED);
    }).pipe(Effect.provide(TestClock.layer())),
  );
});
