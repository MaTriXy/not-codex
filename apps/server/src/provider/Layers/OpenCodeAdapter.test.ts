import * as NodeAssert from "node:assert/strict";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach } from "vite-plus/test";

import {
  ApprovalRequestId,
  OpenCodeSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
} from "@notcodex/contracts";
import { createModelSelection } from "@notcodex/shared/model";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import type { OpenCodeAdapterShape } from "../Services/OpenCodeAdapter.ts";
import {
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  type OpenCodeRuntimeShape,
} from "../opencodeRuntime.ts";
import {
  appendOpenCodeAssistantTextDelta,
  makeOpenCodeAdapter,
  mapPermissionToRequestType,
  mergeOpenCodeAssistantText,
} from "./OpenCodeAdapter.ts";

// Test-local service tag so the rest of the file can keep using `yield* OpenCodeAdapter`.
class OpenCodeAdapter extends Context.Service<OpenCodeAdapter, OpenCodeAdapterShape>()(
  "notcodex/provider/Layers/OpenCodeAdapter.test/OpenCodeAdapter",
) {}

const asThreadId = (value: string): ThreadId => ThreadId.make(value);

it("keeps every OpenCode permission kind actionable", () => {
  NodeAssert.equal(mapPermissionToRequestType("bash"), "command_execution_approval");
  NodeAssert.equal(mapPermissionToRequestType("read"), "file_read_approval");
  NodeAssert.equal(mapPermissionToRequestType("edit"), "file_change_approval");
  NodeAssert.equal(mapPermissionToRequestType("webfetch"), "dynamic_tool_call");
  NodeAssert.equal(mapPermissionToRequestType("future-permission"), "dynamic_tool_call");
});

type MessageEntry = {
  info: {
    id: string;
    role: "user" | "assistant";
  };
  parts: Array<unknown>;
};

const runtimeMock = {
  state: {
    startCalls: [] as string[],
    sessionCreateUrls: [] as string[],
    sessionCreateInputs: [] as Array<Record<string, unknown>>,
    authHeaders: [] as Array<string | null>,
    abortCalls: [] as string[],
    onAbort: undefined as undefined | ((signal?: AbortSignal) => Promise<void>),
    closeCalls: [] as string[],
    revertCalls: [] as Array<{ sessionID: string; messageID?: string }>,
    messageCalls: [] as Array<{ sessionID: string; messageID: string }>,
    messageFailures: 0,
    promptAsyncImplementation: null as (() => Promise<void>) | null,
    autoPromptEcho: true,
    promptEchoEvents: [] as Array<unknown>,
    sessionStatus: "idle" as "idle" | "busy",
    sessionStatusFailures: 0,
    sessionStatusCalls: 0,
    sessionStatusImplementation: null as (() => Promise<unknown>) | null,
    promptCalls: [] as Array<unknown>,
    promptAsyncError: null as Error | null,
    onPrompt: undefined as undefined | ((signal?: AbortSignal) => Promise<void>),
    closeError: null as Error | null,
    messages: [] as MessageEntry[],
    autoConnect: true,
    eventSubscribeObserved: undefined as (() => void) | undefined,
    createdSessionIds: [] as string[],
    subscribedEvents: [] as unknown[],
    parents: new Map<string, string>(),
    children: undefined as
      | undefined
      | ((id: string, signal?: AbortSignal) => Promise<{ id: string; parentID?: string }[]>),
    abortChild: undefined as undefined | ((id: string, signal?: AbortSignal) => Promise<void>),
    lookup: undefined as undefined | ((id: string, signal?: AbortSignal) => Promise<void>),
    pendingPermissions: [] as unknown[],
    listPermissions: undefined as undefined | (() => Promise<unknown[]>),
    pendingQuestions: [] as unknown[],
    replies: [] as unknown[],
    sessionGetIds: [] as string[],
    missingSessionIds: new Set<string>(),
    transientErrorSessionIds: new Set<string>(),
    sessionDirectoryById: new Map<string, string>(),
    sessionUpdateCalls: [] as Array<{ sessionID: string; permission: unknown }>,
    forkCalls: [] as Array<{ sessionID: string; directory?: string }>,
  },
  reset() {
    this.state.startCalls.length = 0;
    this.state.sessionCreateUrls.length = 0;
    this.state.sessionCreateInputs.length = 0;
    this.state.authHeaders.length = 0;
    this.state.abortCalls.length = 0;
    this.state.onAbort = undefined;
    this.state.closeCalls.length = 0;
    this.state.revertCalls.length = 0;
    this.state.messageCalls.length = 0;
    this.state.messageFailures = 0;
    this.state.promptAsyncImplementation = null;
    this.state.autoPromptEcho = true;
    this.state.promptEchoEvents.length = 0;
    this.state.sessionStatus = "idle";
    this.state.sessionStatusFailures = 0;
    this.state.sessionStatusCalls = 0;
    this.state.sessionStatusImplementation = null;
    this.state.promptCalls.length = 0;
    this.state.promptAsyncError = null;
    this.state.onPrompt = undefined;
    this.state.closeError = null;
    this.state.messages = [];
    this.state.autoConnect = true;
    this.state.eventSubscribeObserved = undefined;
    this.state.createdSessionIds = [];
    this.state.subscribedEvents = [];
    this.state.parents.clear();
    this.state.children = undefined;
    this.state.abortChild = undefined;
    this.state.lookup = undefined;
    this.state.pendingPermissions = [];
    this.state.listPermissions = undefined;
    this.state.pendingQuestions = [];
    this.state.replies = [];
    this.state.sessionGetIds.length = 0;
    this.state.missingSessionIds.clear();
    this.state.transientErrorSessionIds.clear();
    this.state.sessionDirectoryById.clear();
    this.state.sessionUpdateCalls.length = 0;
    this.state.forkCalls.length = 0;
  },
};

const OpenCodeRuntimeTestDouble: OpenCodeRuntimeShape = {
  startOpenCodeServerProcess: ({ binaryPath }) =>
    Effect.gen(function* () {
      runtimeMock.state.startCalls.push(binaryPath);
      const url = "http://127.0.0.1:4301";
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          runtimeMock.state.closeCalls.push(url);
          if (runtimeMock.state.closeError) {
            throw runtimeMock.state.closeError;
          }
        }),
      );
      return {
        url,
        exitCode: Effect.never,
        version: "1.14.19",
        isRunning: Effect.succeed(true),
      };
    }),
  connectToOpenCodeServer: ({ serverUrl, serverPassword }) =>
    Effect.gen(function* () {
      const url = serverUrl ?? "http://127.0.0.1:4301";
      // Unconditionally register a scope finalizer for test observability —
      // preserves the `closeCalls` / `closeError` probes that the existing
      // suites rely on. Production code never attaches a finalizer to an
      // external server.
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          runtimeMock.state.closeCalls.push(url);
          if (runtimeMock.state.closeError) {
            throw runtimeMock.state.closeError;
          }
        }),
      );
      return {
        url,
        exitCode: null,
        version: "1.14.19",
        external: Boolean(serverUrl),
        ...(serverPassword ? { serverPassword } : {}),
      };
    }),
  runOpenCodeCommand: () => Effect.succeed({ stdout: "", stderr: "", code: 0 }),
  createOpenCodeSdkClient: ({ baseUrl, serverPassword }) =>
    ({
      session: {
        create: async (input: Record<string, unknown>) => {
          runtimeMock.state.sessionCreateUrls.push(baseUrl);
          runtimeMock.state.sessionCreateInputs.push(input);
          runtimeMock.state.authHeaders.push(
            serverPassword ? `Basic ${btoa(`opencode:${serverPassword}`)}` : null,
          );
          return {
            data: { id: runtimeMock.state.createdSessionIds.shift() ?? `${baseUrl}/session` },
          };
        },
        get: async ({ sessionID }: { sessionID: string }, options?: { signal: AbortSignal }) => {
          await runtimeMock.state.lookup?.(sessionID, options?.signal);
          runtimeMock.state.sessionGetIds.push(sessionID);
          if (runtimeMock.state.transientErrorSessionIds.has(sessionID)) {
            throw new Error("opencode server error", { cause: { status: 500 } });
          }
          if (runtimeMock.state.missingSessionIds.has(sessionID)) {
            throw new Error(`Session not found: ${sessionID}`, {
              cause: { status: 404, body: { name: "NotFoundError" } },
            });
          }
          const directory = runtimeMock.state.sessionDirectoryById.get(sessionID);
          return {
            data: {
              id: sessionID,
              parentID: runtimeMock.state.parents.get(sessionID),
              ...(directory ? { directory } : {}),
            },
          };
        },
        update: async ({ sessionID, permission }: { sessionID: string; permission: unknown }) => {
          runtimeMock.state.sessionUpdateCalls.push({ sessionID, permission });
          return { data: { id: sessionID } };
        },
        fork: async ({ sessionID, directory }: { sessionID: string; directory?: string }) => {
          const forkedId = `${sessionID}_fork`;
          runtimeMock.state.forkCalls.push({ sessionID, ...(directory ? { directory } : {}) });
          return { data: { id: forkedId, ...(directory ? { directory } : {}) } };
        },
        children: async (
          { sessionID }: { sessionID: string },
          options?: { signal: AbortSignal },
        ) => ({
          data: runtimeMock.state.children
            ? await runtimeMock.state.children(sessionID, options?.signal)
            : Array.from(runtimeMock.state.parents, ([id, parentID]) => ({ id, parentID })).filter(
                (c) => c.parentID === sessionID,
              ),
        }),
        abort: async ({ sessionID }: { sessionID: string }, options?: { signal: AbortSignal }) => {
          runtimeMock.state.abortCalls.push(sessionID);
          await runtimeMock.state.abortChild?.(sessionID, options?.signal);
          await runtimeMock.state.onAbort?.(options?.signal);
        },
        status: async () => {
          runtimeMock.state.sessionStatusCalls += 1;
          if (runtimeMock.state.sessionStatusImplementation) {
            return await runtimeMock.state.sessionStatusImplementation();
          }
          if (runtimeMock.state.sessionStatusFailures > 0) {
            runtimeMock.state.sessionStatusFailures -= 1;
            throw new Error("status failed");
          }
          return {
            data:
              runtimeMock.state.sessionStatus === "idle"
                ? {}
                : { "http://127.0.0.1:9999/session": { type: "busy" as const } },
          };
        },
        promptAsync: async (input: unknown, options?: { signal: AbortSignal }) => {
          await runtimeMock.state.onPrompt?.(options?.signal);
          runtimeMock.state.promptCalls.push(input);
          await runtimeMock.state.promptAsyncImplementation?.();
          if (runtimeMock.state.promptAsyncError) {
            throw runtimeMock.state.promptAsyncError;
          }
          if (
            runtimeMock.state.autoPromptEcho &&
            typeof input === "object" &&
            input !== null &&
            "sessionID" in input &&
            "messageID" in input &&
            typeof input.sessionID === "string" &&
            typeof input.messageID === "string"
          ) {
            runtimeMock.state.messages.push({
              info: { id: input.messageID, role: "user" },
              parts: [],
            });
            runtimeMock.state.promptEchoEvents.push({
              id: `evt-auto-user-${input.messageID}`,
              type: "message.updated",
              properties: {
                sessionID: input.sessionID,
                info: { id: input.messageID, role: "user" },
              },
            });
          }
        },
        messages: async () => ({ data: runtimeMock.state.messages }),
        message: async ({ sessionID, messageID }: { sessionID: string; messageID: string }) => {
          runtimeMock.state.messageCalls.push({ sessionID, messageID });
          if (runtimeMock.state.messageFailures > 0) {
            runtimeMock.state.messageFailures -= 1;
            throw new Error("message lookup failed", { cause: { status: 500 } });
          }
          const message = runtimeMock.state.messages.find((entry) => entry.info.id === messageID);
          if (!message) {
            throw new Error(`Message not found: ${messageID}`, {
              cause: { status: 404, body: { name: "NotFoundError" } },
            });
          }
          return { data: message };
        },
        revert: async ({ sessionID, messageID }: { sessionID: string; messageID?: string }) => {
          runtimeMock.state.revertCalls.push({
            sessionID,
            ...(messageID ? { messageID } : {}),
          });
          if (!messageID) {
            runtimeMock.state.messages = [];
            return;
          }

          const targetIndex = runtimeMock.state.messages.findIndex(
            (entry) => entry.info.id === messageID,
          );
          runtimeMock.state.messages =
            targetIndex >= 0
              ? runtimeMock.state.messages.slice(0, targetIndex + 1)
              : runtimeMock.state.messages;
        },
      },
      permission: {
        list: async () => ({
          data:
            (await runtimeMock.state.listPermissions?.()) ?? runtimeMock.state.pendingPermissions,
        }),
        reply: async (input: unknown) => runtimeMock.state.replies.push(input),
      },
      question: {
        list: async () => ({ data: runtimeMock.state.pendingQuestions }),
        reply: async (input: unknown) => runtimeMock.state.replies.push(input),
      },
      event: {
        subscribe: async () => ({
          stream: (async function* () {
            runtimeMock.state.eventSubscribeObserved?.();
            if (runtimeMock.state.autoConnect) yield { type: "server.connected", properties: {} };
            for (const event of runtimeMock.state.subscribedEvents) {
              const resolved = await event;
              while (runtimeMock.state.promptEchoEvents.length)
                yield runtimeMock.state.promptEchoEvents.shift();
              yield resolved;
            }
          })(),
        }),
      },
    }) as unknown as ReturnType<OpenCodeRuntimeShape["createOpenCodeSdkClient"]>,
  loadOpenCodeInventory: () =>
    Effect.fail(
      new OpenCodeRuntimeError({
        operation: "loadOpenCodeInventory",
        detail: "OpenCodeRuntimeTestDouble.loadOpenCodeInventory not used in this test",
        cause: null,
      }),
    ),
  loadInventoryFromCli: () =>
    Effect.fail(
      new OpenCodeRuntimeError({
        operation: "loadInventoryFromCli",
        detail: "OpenCodeRuntimeTestDouble.loadInventoryFromCli not used in this test",
      }),
    ),
};

const providerSessionDirectoryTestLayer = Layer.succeed(ProviderSessionDirectory, {
  upsert: () => Effect.void,
  getProvider: () =>
    Effect.die(new Error("ProviderSessionDirectory.getProvider is not used in test")),
  getBinding: () => Effect.succeed(Option.none()),
  listThreadIds: () => Effect.succeed([]),
  listBindings: () => Effect.succeed([]),
});

// The adapter now receives its settings as a plain argument (the old design
// read from `ServerSettingsService` internally). The test-only
// `ServerSettingsService` below is still kept because other dependencies in
// the layer graph reach for it — but the routing values the assertions
// probe (serverUrl, serverPassword) must be threaded directly through the
// decoded `OpenCodeSettings`.
const openCodeAdapterTestSettings = Schema.decodeSync(OpenCodeSettings)({
  binaryPath: "fake-opencode",
  serverUrl: "http://127.0.0.1:9999",
  serverPassword: "secret-password",
});

const OpenCodeAdapterTestLayer = Layer.effect(
  OpenCodeAdapter,
  makeOpenCodeAdapter(openCodeAdapterTestSettings),
).pipe(
  Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
  Layer.provideMerge(
    ServerSettingsService.layerTest({
      providers: {
        opencode: {
          binaryPath: "fake-opencode",
          serverUrl: "http://127.0.0.1:9999",
          serverPassword: "secret-password",
        },
      },
    }),
  ),
  Layer.provideMerge(providerSessionDirectoryTestLayer),
  Layer.provideMerge(NodeServices.layer),
);

beforeEach(() => {
  runtimeMock.reset();
});

const advanceTestClock = (ms: number) =>
  TestClock.adjust(`${ms} millis`).pipe(Effect.andThen(Effect.yieldNow));

it.layer(OpenCodeAdapterTestLayer)("OpenCodeAdapterLive", (it) => {
  it.effect("fails startup when the OpenCode event stream does not connect", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-connect-timeout");
      runtimeMock.state.autoConnect = false;

      const startFiber = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* advanceTestClock(10_000);

      const result = yield* Fiber.join(startFiber);
      NodeAssert.equal(result._tag, "Failure");
      NodeAssert.equal(result.failure._tag, "ProviderAdapterRequestError");
      NodeAssert.equal(result.failure.method, "event.subscribe");
      NodeAssert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("closes a connecting session when startup is interrupted", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-connect-interrupted");
      const eventSubscribeObserved = Promise.withResolvers<void>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.eventSubscribeObserved = () => eventSubscribeObserved.resolve(undefined);

      const startFiber = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => eventSubscribeObserved.promise);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(startFiber);

      NodeAssert.deepEqual(runtimeMock.state.closeCalls, ["http://127.0.0.1:9999"]);
      NodeAssert.deepEqual(runtimeMock.state.abortCalls, ["http://127.0.0.1:9999/session"]);
      NodeAssert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("stops a connecting session and rejects its waiting send", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-stop-connecting");
      const eventSubscribeObserved = Promise.withResolvers<void>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.eventSubscribeObserved = () => eventSubscribeObserved.resolve(undefined);

      const startFiber = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => eventSubscribeObserved.promise);
      const connecting = (yield* adapter.listSessions()).find(
        (session) => session.threadId === threadId,
      );
      NodeAssert.equal(connecting?.status, "connecting");

      const sendFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Must not be sent",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.exit, Effect.forkChild);
      yield* Effect.yieldNow;
      NodeAssert.equal(runtimeMock.state.promptCalls.length, 0);

      yield* adapter.stopSession(threadId);
      const startResult = yield* Fiber.join(startFiber);
      const sendResult = yield* Fiber.join(sendFiber);
      NodeAssert.equal(startResult._tag, "Failure");
      NodeAssert.equal(sendResult._tag, "Failure");
      NodeAssert.equal(runtimeMock.state.promptCalls.length, 0);
      NodeAssert.deepEqual(runtimeMock.state.closeCalls, ["http://127.0.0.1:9999"]);
      NodeAssert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("stopAll closes a connecting session and releases startup", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-stop-all-connecting");
      const eventSubscribeObserved = Promise.withResolvers<void>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.eventSubscribeObserved = () => eventSubscribeObserved.resolve(undefined);

      const startFiber = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => eventSubscribeObserved.promise);
      const sessionCount = (yield* adapter.listSessions()).length;

      yield* adapter.stopAll();
      const startResult = yield* Fiber.join(startFiber);
      NodeAssert.equal(startResult._tag, "Failure");
      NodeAssert.equal(runtimeMock.state.closeCalls.length, sessionCount);
      NodeAssert.equal(yield* adapter.hasSession(threadId), false);
    }),
  );

  it.effect("keeps one session when concurrent starts cross the connection barrier", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-concurrent-start");
      const connectionEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.createdSessionIds.push("ses_race_a", "ses_race_b");
      runtimeMock.state.subscribedEvents = [connectionEvent.promise];

      const firstStart = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      const secondStart = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      connectionEvent.resolve({
        id: "evt-concurrent-start-connected",
        type: "server.connected",
        properties: {},
      });

      const [firstSession, secondSession] = yield* Effect.all([
        Fiber.join(firstStart),
        Fiber.join(secondStart),
      ]);
      const sessions = yield* adapter.listSessions();
      const threadSessions = sessions.filter((session) => session.threadId === threadId);
      NodeAssert.equal(threadSessions.length, 1);
      NodeAssert.deepEqual(firstSession.resumeCursor, secondSession.resumeCursor);
      NodeAssert.equal(firstSession.status, "ready");
      NodeAssert.equal(secondSession.status, "ready");
      const winnerId = (threadSessions[0]?.resumeCursor as { sessionId?: string } | undefined)
        ?.sessionId;
      NodeAssert.ok(winnerId === "ses_race_a" || winnerId === "ses_race_b");
      NodeAssert.deepEqual(runtimeMock.state.abortCalls, [
        winnerId === "ses_race_a" ? "ses_race_b" : "ses_race_a",
      ]);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reuses a published connecting session after it becomes ready", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-reuse-connecting");
      const connectionEvent = Promise.withResolvers<unknown>();
      const eventSubscribeObserved = Promise.withResolvers<void>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.eventSubscribeObserved = () => eventSubscribeObserved.resolve(undefined);
      runtimeMock.state.subscribedEvents = [connectionEvent.promise];

      const owningStart = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => eventSubscribeObserved.promise);
      const reusedStart = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      NodeAssert.equal(runtimeMock.state.sessionCreateUrls.length, 1);

      connectionEvent.resolve({
        id: "evt-reused-start-connected",
        type: "server.connected",
        properties: {},
      });
      const [ownedSession, reusedSession] = yield* Effect.all([
        Fiber.join(owningStart),
        Fiber.join(reusedStart),
      ]);
      NodeAssert.equal(ownedSession.status, "ready");
      NodeAssert.equal(reusedSession.status, "ready");
      NodeAssert.deepEqual(ownedSession.resumeCursor, reusedSession.resumeCursor);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("does not let an old held stop delete its replacement", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-old-stop-replacement");
      const abortStarted = Promise.withResolvers<void>();
      const abortRelease = Promise.withResolvers<void>();
      runtimeMock.state.createdSessionIds.push("ses_old", "ses_replacement");

      const oldSession = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      runtimeMock.state.onAbort = async () => {
        abortStarted.resolve(undefined);
        await abortRelease.promise;
      };
      const oldStop = yield* adapter.stopSession(threadId).pipe(Effect.forkChild);
      yield* Effect.promise(() => abortStarted.promise);

      const replacement = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      NodeAssert.deepEqual(oldSession.resumeCursor, { schemaVersion: 1, sessionId: "ses_old" });
      NodeAssert.deepEqual(replacement.resumeCursor, {
        schemaVersion: 1,
        sessionId: "ses_replacement",
      });

      abortRelease.resolve(undefined);
      yield* Fiber.join(oldStop);
      const current = (yield* adapter.listSessions()).find(
        (session) => session.threadId === threadId,
      );
      NodeAssert.deepEqual(current?.resumeCursor, replacement.resumeCursor);

      runtimeMock.state.onAbort = undefined;
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("replaces a stopped connecting session while its teardown is held", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-stopped-connecting-retry");
      const eventSubscribeObserved = Promise.withResolvers<void>();
      const abortStarted = Promise.withResolvers<void>();
      const abortRelease = Promise.withResolvers<void>();
      runtimeMock.state.autoConnect = false;
      runtimeMock.state.eventSubscribeObserved = () => eventSubscribeObserved.resolve(undefined);
      runtimeMock.state.createdSessionIds.push("ses_connecting_old", "ses_connecting_replacement");

      const oldStart = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId,
          runtimeMode: "full-access",
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => eventSubscribeObserved.promise);

      runtimeMock.state.onAbort = async () => {
        abortStarted.resolve(undefined);
        await abortRelease.promise;
      };
      const oldStop = yield* adapter.stopSession(threadId).pipe(Effect.forkChild);
      yield* Effect.promise(() => abortStarted.promise);

      runtimeMock.state.autoConnect = true;
      runtimeMock.state.onAbort = undefined;
      const replacement = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      NodeAssert.equal(replacement.status, "ready");
      NodeAssert.deepEqual(replacement.resumeCursor, {
        schemaVersion: 1,
        sessionId: "ses_connecting_replacement",
      });

      abortRelease.resolve(undefined);
      const oldStartResult = yield* Fiber.join(oldStart);
      yield* Fiber.join(oldStop);
      NodeAssert.equal(oldStartResult._tag, "Failure");
      const current = (yield* adapter.listSessions()).find(
        (session) => session.threadId === threadId,
      );
      NodeAssert.deepEqual(current?.resumeCursor, replacement.resumeCursor);

      yield* adapter.stopSession(threadId);
    }),
  );

  const permission = (id: string, sessionID: string) => ({
    id,
    sessionID,
    permission: "bash",
    patterns: ["pwd"],
    metadata: {},
    always: [],
  });
  const question = (id: string, sessionID: string) => ({
    id,
    sessionID,
    questions: [
      {
        header: "Scope",
        question: "Choose",
        options: [{ label: "Workspace", description: "Here" }],
      },
    ],
  });

  it.effect(
    "routes child approvals and questions without adopting child output or unrelated requests",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("thread-child-requests");
        const reply = Promise.withResolvers<unknown>();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => reply.resolve({ type: "server.connected", properties: {} })),
        );
        runtimeMock.state.subscribedEvents = [
          {
            type: "session.created",
            properties: { info: { id: "child", parentID: "http://127.0.0.1:9999/session" } },
          },
          { type: "session.updated", properties: { info: { id: "child", title: "Child title" } } },
          { type: "permission.asked", properties: permission("other", "unrelated") },
          { type: "permission.asked", properties: permission("per", "child") },
          { type: "permission.asked", properties: permission("per", "child") },
          { type: "question.asked", properties: question("que", "child") },
          reply.promise,
          {
            type: "question.replied",
            properties: { sessionID: "child", requestID: "que", answers: [["Workspace"]] },
          },
        ];
        const opened = yield* adapter.streamEvents.pipe(
          Stream.filter(
            (e) =>
              e.threadId === threadId &&
              e.type !== "session.started" &&
              e.type !== "thread.started",
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "approval-required",
        });
        const events = Array.from(yield* Fiber.join(opened).pipe(Effect.timeout("1 second")));
        NodeAssert.deepEqual(
          events.map((e) => e.type),
          ["request.opened", "user-input.requested"],
        );
        NodeAssert.deepEqual(
          events.map((e) => e.requestId),
          ["per", "que"],
        );
        NodeAssert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              adapter.respondToRequest(threadId, ApprovalRequestId.make("other"), "accept"),
            ),
          ),
        );
        yield* adapter.respondToRequest(
          threadId,
          ApprovalRequestId.make("per"),
          "acceptForSession",
        );
        yield* adapter.respondToUserInput(threadId, ApprovalRequestId.make("que"), {
          Scope: "Workspace",
        });
        NodeAssert.deepEqual(runtimeMock.state.replies, [
          { requestID: "per", reply: "always" },
          { requestID: "que", answers: [["Workspace"]] },
        ]);
        const resolved = yield* adapter.streamEvents.pipe(
          Stream.filter((e) => e.threadId === threadId),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        reply.resolve({
          type: "permission.replied",
          properties: { sessionID: "child", requestID: "per", reply: "always" },
        });
        NodeAssert.deepEqual(
          Array.from(yield* Fiber.join(resolved).pipe(Effect.timeout("1 second"))).map(
            (e) => e.type,
          ),
          ["request.resolved", "user-input.resolved"],
        );
        yield* adapter.stopSession(threadId);
      }).pipe(TestClock.withLive),
  );

  it.effect("keeps nested OpenCode requests answerable after the parent turn fails", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("child-after-failure");
      const root = "http://127.0.0.1:9999/session";
      const begin = Promise.withResolvers<unknown>();
      const state = runtimeMock.state;
      state.subscribedEvents = [
        { type: "session.created", properties: { info: { id: "child", parentID: root } } },
        { type: "session.created", properties: { info: { id: "nested", parentID: "child" } } },
        begin.promise,
        {
          type: "session.error",
          properties: {
            sessionID: root,
            error: { name: "APIError", data: { message: "Turn failed", isRetryable: false } },
          },
        },
        { type: "question.asked", properties: question("after", "nested") },
      ];
      const events = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.threadId === threadId &&
            (event.type === "turn.completed" ||
              event.type === "request.opened" ||
              event.type === "user-input.requested"),
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "approval-required",
      });
      const { turnId } = yield* adapter.sendTurn({
        threadId,
        input: "Check",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      begin.resolve({ type: "permission.asked", properties: permission("before", "child") });
      const observed = Array.from(yield* Fiber.join(events).pipe(Effect.timeout("2 seconds")));
      NodeAssert.deepEqual(
        observed.map((event) => event.type),
        ["request.opened", "turn.completed", "user-input.requested"],
      );
      const failed = observed.find((event) => event.type === "turn.completed");
      NodeAssert.equal(failed?.turnId, turnId);
      NodeAssert.equal(failed?.payload.state, "failed");
      NodeAssert.deepEqual(state.abortCalls, []);
      yield* adapter.respondToRequest(threadId, ApprovalRequestId.make("before"), "accept");
      yield* adapter.respondToUserInput(threadId, ApprovalRequestId.make("after"), {
        Scope: "Workspace",
      });
      NodeAssert.deepEqual(state.replies, [
        { requestID: "before", reply: "once" },
        { requestID: "after", answers: [["Workspace"]] },
      ]);
      yield* adapter.stopSession(threadId);
    }).pipe(TestClock.withLive),
  );

  it.effect(
    "recovers nested requests on resume and excludes cyclic, missing and unrelated sessions",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("nested-requests");
        const state = runtimeMock.state;
        state.parents
          .set("child", "root")
          .set("nested", "child")
          .set("cycle", "loop")
          .set("loop", "cycle");
        state.missingSessionIds.add("stale");
        state.pendingPermissions = ["cycle", "unrelated", "stale", "nested"].map((id) =>
          permission(id, id),
        );
        state.pendingQuestions = [question("que", "child")];
        const opened = yield* adapter.streamEvents.pipe(
          Stream.filter(
            (e) =>
              e.threadId === threadId &&
              (e.type === "request.opened" || e.type === "user-input.requested"),
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "approval-required",
          resumeCursor: { schemaVersion: 1, sessionId: "root" },
        });
        const events = Array.from(yield* Fiber.join(opened).pipe(Effect.timeout("1 second")));
        NodeAssert.deepEqual(events.map((e) => e.requestId).toSorted(), ["nested", "que"]);
        for (const id of ["stale", "cycle", "unrelated"])
          NodeAssert.ok(
            Exit.isFailure(
              yield* Effect.exit(
                adapter.respondToRequest(threadId, ApprovalRequestId.make(id), "accept"),
              ),
            ),
          );
        yield* adapter.stopSession(threadId);
      }).pipe(TestClock.withLive),
  );

  it.effect(
    "ignores answered requests during lookup without blocking the parent or another child",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("request-race");
        const root = "http://127.0.0.1:9999/session";
        const held = Promise.withResolvers<void>();
        const state = runtimeMock.state;
        state.parents.set("slow", root).set("ready", root);
        state.lookup = async (id) => {
          if (id === "slow") await held.promise;
        };
        state.subscribedEvents = [
          { type: "permission.asked", properties: permission("finished", "slow") },
          {
            type: "permission.replied",
            properties: { sessionID: "slow", requestID: "finished", reply: "once" },
          },
          { type: "permission.asked", properties: permission("root-ask", root) },
          { type: "permission.asked", properties: permission("ready-ask", "ready") },
        ];
        const opened = yield* adapter.streamEvents.pipe(
          Stream.filter((e) => e.threadId === threadId && e.type === "request.opened"),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "approval-required",
        });
        const events = Array.from(yield* Fiber.join(opened).pipe(Effect.timeout("1 second")));
        NodeAssert.deepEqual(
          events.map((e) => e.requestId),
          ["root-ask", "ready-ask"],
        );
        held.resolve();
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        NodeAssert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              adapter.respondToRequest(threadId, ApprovalRequestId.make("finished"), "accept"),
            ),
          ),
        );
        yield* adapter.stopSession(threadId);
      }).pipe(TestClock.withLive),
  );

  it.effect("reruns recovery when the event stream connects during the startup snapshot", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-connected-recovery-rerun");
      const firstListStarted = Promise.withResolvers<void>();
      const firstListRelease = Promise.withResolvers<void>();
      const pending = permission("per_connected", "ses_existing_child");
      runtimeMock.state.parents.set("ses_existing_child", "ses_parent");
      let permissionListCalls = 0;
      runtimeMock.state.listPermissions = async () => {
        permissionListCalls++;
        if (permissionListCalls === 1) {
          firstListStarted.resolve(undefined);
          await firstListRelease.promise;
          return [];
        }
        return [pending];
      };
      const reconnect = Promise.withResolvers<unknown>();
      runtimeMock.state.subscribedEvents = [reconnect.promise];

      const openedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "request.opened"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "approval-required",
        resumeCursor: { schemaVersion: 1, sessionId: "ses_parent" },
      });
      yield* Effect.promise(() => firstListStarted.promise);
      reconnect.resolve({ id: "evt-connected", type: "server.connected", properties: {} });
      yield* advanceTestClock(1);
      NodeAssert.equal(permissionListCalls, 1);
      firstListRelease.resolve(undefined);

      const opened = Option.getOrUndefined(
        yield* Fiber.join(openedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(opened?.requestId, pending.id);
      NodeAssert.equal(permissionListCalls, 2);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("aborts an in-flight ancestry lookup when the parent session stops", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("stop-lookup");
      const started = Promise.withResolvers<AbortSignal | undefined>();
      runtimeMock.state.lookup = async (_id, signal) => {
        started.resolve(signal);
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      };
      runtimeMock.state.subscribedEvents = [
        { type: "question.asked", properties: question("que", "child") },
      ];
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "approval-required",
      });
      const signal = yield* Effect.promise(() => started.promise).pipe(Effect.timeout("1 second"));
      yield* adapter.stopSession(threadId).pipe(Effect.timeout("1 second"));
      NodeAssert.equal(signal?.aborted, true);
    }).pipe(TestClock.withLive),
  );

  it.effect("lets OpenCode own session title generation and emits title metadata updates", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-title-sync");
      runtimeMock.state.subscribedEvents = [
        {
          type: "session.updated",
          properties: {
            info: {
              id: "http://127.0.0.1:9999/session",
              title: "Investigate OpenCode title sync",
            },
          },
        },
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      NodeAssert.equal(runtimeMock.state.sessionCreateInputs.length, 1);
      NodeAssert.equal("title" in (runtimeMock.state.sessionCreateInputs[0] ?? {}), false);

      const metadataUpdated = events.find((event) => event.type === "thread.metadata.updated");
      NodeAssert.ok(metadataUpdated);
      if (metadataUpdated.type === "thread.metadata.updated") {
        NodeAssert.equal(metadataUpdated.payload.name, "Investigate OpenCode title sync");
      }
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reuses a configured OpenCode server URL instead of spawning a local server", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;

      const session = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode"),
        runtimeMode: "full-access",
      });

      NodeAssert.equal(session.provider, "opencode");
      NodeAssert.equal(session.threadId, "thread-opencode");
      NodeAssert.deepEqual(runtimeMock.state.startCalls, []);
      NodeAssert.deepEqual(runtimeMock.state.sessionCreateUrls, ["http://127.0.0.1:9999"]);
      NodeAssert.deepEqual(runtimeMock.state.authHeaders, [
        `Basic ${btoa("opencode:secret-password")}`,
      ]);
    }),
  );

  it.effect("returns a cursor and resumes the persisted OpenCode session on follow-up", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const freshThread = asThreadId("thread-opencode-cursor");
      const fresh = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: freshThread,
        runtimeMode: "full-access",
      });
      NodeAssert.deepEqual(fresh.resumeCursor, {
        schemaVersion: 1,
        sessionId: "http://127.0.0.1:9999/session",
      });
      yield* adapter.stopSession(freshThread);

      runtimeMock.reset();
      const resumedThread = asThreadId("thread-opencode-resume");
      const resumed = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: resumedThread,
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 1, sessionId: "ses_persisted" },
      });
      NodeAssert.deepEqual(runtimeMock.state.sessionGetIds, ["ses_persisted"]);
      NodeAssert.deepEqual(runtimeMock.state.sessionCreateUrls, []);
      NodeAssert.deepEqual(resumed.resumeCursor, {
        schemaVersion: 1,
        sessionId: "ses_persisted",
      });
      NodeAssert.equal(runtimeMock.state.sessionUpdateCalls[0]?.sessionID, "ses_persisted");

      const turn = yield* adapter.sendTurn({
        threadId: resumedThread,
        input: "continue",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "anthropic/sonnet",
        ),
      });
      NodeAssert.equal(
        (runtimeMock.state.promptCalls[0] as { sessionID: string }).sessionID,
        "ses_persisted",
      );
      NodeAssert.deepEqual(turn.resumeCursor, resumed.resumeCursor);
      yield* adapter.stopSession(resumedThread);
    }),
  );

  it.effect(
    "sends empty parts only for an explicit native OpenCode continuation on the idle session",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("thread-resume-native");
        const nativeResume = { nativeThreadId: "ses_stopped" };
        const modelSelection = createModelSelection(
          ProviderInstanceId.make("opencode"),
          "anthropic/sonnet",
        );
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: nativeResume.nativeThreadId },
          nativeResume,
        });
        const resume = { threadId, modelSelection, nativeResume };
        let offers = 0;
        const offer = Effect.sync(() => {
          offers++;
        });
        yield* Effect.flip(adapter.sendTurn({ threadId, modelSelection }, offer));
        yield* Effect.flip(adapter.sendTurn({ ...resume, input: "duplicate" }, offer));
        yield* Effect.flip(
          adapter.sendTurn({ ...resume, nativeResume: { nativeThreadId: "ses_foreign" } }, offer),
        );
        yield* adapter.sendTurn(resume, offer);
        yield* Effect.flip(adapter.sendTurn(resume, offer));
        NodeAssert.equal(offers, 1);
        NodeAssert.equal(runtimeMock.state.promptCalls.length, 1);
        const request = runtimeMock.state.promptCalls[0] as { sessionID: string; parts: unknown[] };
        NodeAssert.equal(request.sessionID, nativeResume.nativeThreadId);
        NodeAssert.deepEqual(request.parts, []);
        yield* adapter.stopSession(threadId);
      }),
  );

  it.effect("never replaces or forks a missing or moved native OpenCode continuation", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.missingSessionIds.add("ses_missing");
      runtimeMock.state.sessionDirectoryById.set("ses_moved", "/different");
      for (const id of ["ses_missing", "ses_moved", "ses_mismatch"]) {
        yield* Effect.flip(
          adapter.startSession({
            threadId: asThreadId("thread-" + id),
            provider: ProviderDriverKind.make("opencode"),
            runtimeMode: "full-access",
            cwd: "/workspace",
            resumeCursor: { schemaVersion: 1, sessionId: id },
            nativeResume: { nativeThreadId: id === "ses_mismatch" ? "ses_previous" : id },
          }),
        );
      }
      NodeAssert.deepEqual(runtimeMock.state.sessionCreateUrls, []);
      NodeAssert.deepEqual(runtimeMock.state.sessionUpdateCalls, []);
      NodeAssert.deepEqual(runtimeMock.state.forkCalls, []);
      NodeAssert.deepEqual(runtimeMock.state.promptCalls, []);
    }),
  );

  it.effect("starts fresh only for a confirmed missing resume session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.missingSessionIds.add("ses_missing");
      const threadId = asThreadId("thread-opencode-missing-resume");
      const session = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 1, sessionId: "ses_missing" },
      });
      NodeAssert.deepEqual(runtimeMock.state.sessionGetIds, ["ses_missing"]);
      NodeAssert.equal(runtimeMock.state.sessionCreateUrls.length, 1);
      NodeAssert.notEqual((session.resumeCursor as { sessionId: string }).sessionId, "ses_missing");
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("propagates transient resume errors without losing conversation context", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.transientErrorSessionIds.add("ses_transient");
      const result = yield* adapter
        .startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-opencode-transient-resume"),
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: "ses_transient" },
        })
        .pipe(Effect.result);
      NodeAssert.equal(result._tag, "Failure");
      NodeAssert.deepEqual(runtimeMock.state.sessionCreateUrls, []);
    }),
  );

  it.effect("forks a resumed session when its working directory changed", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      runtimeMock.state.sessionDirectoryById.set("ses_other_cwd", "/different/worktree");
      const threadId = asThreadId("thread-opencode-fork-resume");
      const session = yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
        resumeCursor: { schemaVersion: 1, sessionId: "ses_other_cwd" },
      });
      NodeAssert.equal(runtimeMock.state.forkCalls[0]?.sessionID, "ses_other_cwd");
      NodeAssert.deepEqual(session.resumeCursor, {
        schemaVersion: 1,
        sessionId: "ses_other_cwd_fork",
      });
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("fails sendTurn for missing sessions through the typed error channel", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const result = yield* adapter
        .sendTurn({
          threadId: asThreadId("thread-opencode-missing-send"),
          input: "hello",
          attachments: [],
        })
        .pipe(Effect.result);

      NodeAssert.equal(result._tag, "Failure");
      NodeAssert.equal(result.failure._tag, "ProviderAdapterSessionNotFoundError");
      NodeAssert.equal(result.failure.provider, "opencode");
      NodeAssert.equal(result.failure.threadId, "thread-opencode-missing-send");
    }),
  );

  it.effect("fails stopSession for missing sessions through the typed error channel", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const result = yield* adapter
        .stopSession(asThreadId("thread-opencode-missing-stop"))
        .pipe(Effect.result);

      NodeAssert.equal(result._tag, "Failure");
      NodeAssert.equal(result.failure._tag, "ProviderAdapterSessionNotFoundError");
      NodeAssert.equal(result.failure.provider, "opencode");
      NodeAssert.equal(result.failure.threadId, "thread-opencode-missing-stop");
    }),
  );

  it.effect("bounds remote teardown and cancels the held HTTP request before cleanup", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("timeout-abort");
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "full-access",
      });
      const started = Promise.withResolvers<AbortSignal | undefined>();
      runtimeMock.state.onAbort = async (signal) => {
        started.resolve(signal);
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      };
      const stop = yield* adapter.stopSession(threadId).pipe(Effect.forkChild);
      const signal = yield* Effect.promise(() => started.promise);
      yield* advanceTestClock(999);
      NodeAssert.equal(stop.pollUnsafe(), undefined);
      NodeAssert.equal(signal?.aborted, false);
      NodeAssert.deepEqual(runtimeMock.state.closeCalls, []);
      yield* advanceTestClock(1);
      NodeAssert.equal(signal?.aborted, true);
      yield* Fiber.join(stop);
      NodeAssert.deepEqual(runtimeMock.state.closeCalls, ["http://127.0.0.1:9999"]);
    }),
  );

  it.effect("stops a configured-server session without trying to own server lifecycle", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-opencode"),
        runtimeMode: "full-access",
      });

      yield* adapter.stopSession(asThreadId("thread-opencode"));

      NodeAssert.deepEqual(runtimeMock.state.startCalls, []);
      NodeAssert.deepEqual(
        runtimeMock.state.abortCalls.includes("http://127.0.0.1:9999/session"),
        true,
      );
    }),
  );

  it.effect("emits one session.exited event when stopping a session", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-stop-event");
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      yield* adapter.stopSession(threadId);

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      NodeAssert.deepEqual(
        events.map((event) => event.type),
        ["session.started", "thread.started", "session.exited"],
      );
    }),
  );

  it.effect("clears session state even when cleanup finalizers throw", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-stop-all-a"),
        runtimeMode: "full-access",
      });
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-stop-all-b"),
        runtimeMode: "full-access",
      });

      runtimeMock.state.closeError = new Error("close failed");
      // `stopAll` relies on `stopOpenCodeContext`, which is typed as
      // never-failing. A throwing finalizer surfaces as a defect — `Effect.exit`
      // captures it so the assertions can still run. The key invariant we're
      // validating is "the sessions map and close-call probes reflect cleanup
      // attempts regardless of finalizer outcome".
      yield* Effect.exit(adapter.stopAll());
      const sessions = yield* adapter.listSessions();

      NodeAssert.deepEqual(runtimeMock.state.closeCalls, [
        "http://127.0.0.1:9999",
        "http://127.0.0.1:9999",
      ]);
      NodeAssert.deepEqual(sessions, []);
    }),
  );

  it.effect("completes streamEvents when the adapter scope closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential");
      let scopeClosed = false;

      try {
        const adapterLayer = Layer.effect(
          OpenCodeAdapter,
          makeOpenCodeAdapter(openCodeAdapterTestSettings),
        ).pipe(
          Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
          Layer.provideMerge(ServerSettingsService.layerTest()),
          Layer.provideMerge(providerSessionDirectoryTestLayer),
          Layer.provideMerge(NodeServices.layer),
        );
        const context = yield* Layer.buildWithScope(adapterLayer, scope);
        const adapter = yield* Effect.service(OpenCodeAdapter).pipe(Effect.provide(context));
        const eventsFiber = yield* adapter.streamEvents.pipe(Stream.runCollect, Effect.forkChild);

        yield* Scope.close(scope, Exit.void);
        scopeClosed = true;

        const exit = yield* Fiber.await(eventsFiber).pipe(Effect.timeout("1 second"));
        NodeAssert.equal(Exit.hasInterrupts(exit), true);
      } finally {
        if (!scopeClosed) {
          yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
        }
      }
    }),
  );

  it.effect("rolls back session state when sendTurn fails before OpenCode accepts the prompt", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-send-turn-failure"),
        runtimeMode: "full-access",
      });

      runtimeMock.state.promptAsyncError = new Error("prompt failed");
      const error = yield* adapter
        .sendTurn({
          threadId: asThreadId("thread-send-turn-failure"),
          input: "Fix it",
          modelSelection: {
            instanceId: ProviderInstanceId.make("opencode"),
            model: "openai/gpt-5",
          },
        })
        .pipe(Effect.flip);
      const sessions = yield* adapter.listSessions();

      NodeAssert.equal(error._tag, "ProviderAdapterRequestError");
      if (error._tag !== "ProviderAdapterRequestError") {
        throw new Error("Unexpected error type");
      }
      NodeAssert.equal(error.detail, "prompt failed");
      NodeAssert.equal(
        error.message,
        "Provider adapter request failed (opencode) for session.promptAsync: prompt failed",
      );
      NodeAssert.equal(sessions.length, 1);
      NodeAssert.equal(sessions[0]?.status, "ready");
      NodeAssert.equal(sessions[0]?.activeTurnId, undefined);
      NodeAssert.equal(sessions[0]?.lastError, "prompt failed");
    }),
  );

  const prompt = (threadId: ThreadId) => ({
    threadId,
    input: "first",
    modelSelection: { instanceId: ProviderInstanceId.make("opencode"), model: "openai/gpt-5" },
  });

  it.effect(
    "waits for nested OpenCode sessions before resuming and ignores unrelated children and cycles",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("stop-descendants");
        const root = "ses_root";
        const state = runtimeMock.state;
        state.createdSessionIds.push(root);
        const ready = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const event = Promise.withResolvers<unknown>();
        state.subscribedEvents = [event.promise];
        state.children = async (id) =>
          id === root
            ? [{ id: "a", parentID: root }, { id: "other", parentID: "foreign" }, { id: "a" }]
            : id === "a"
              ? [{ id: "b", parentID: "a" }, { id: root }]
              : [];
        state.abortChild = async (id, signal) => {
          if (id === root) {
            event.resolve({
              type: "session.error",
              properties: {
                sessionID: root,
                error: { name: "MessageAbortedError", data: { message: "stopped" } },
              },
            });
            await new Promise<void>((resolve) =>
              signal?.addEventListener("abort", () => resolve(), { once: true }),
            );
          }
          if (id === "b") {
            ready.resolve();
            await release.promise;
          }
        };
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "approval-required",
        });
        const turn = yield* adapter.sendTurn(prompt(threadId));
        const stop = yield* adapter.interruptTurn(threadId, turn.turnId).pipe(Effect.forkChild);
        yield* Effect.promise(() => ready.promise);
        const duplicate = yield* adapter
          .interruptTurn(threadId, turn.turnId)
          .pipe(Effect.forkChild);
        const next = yield* adapter.sendTurn(prompt(threadId)).pipe(Effect.forkChild);
        yield* advanceTestClock(1);
        NodeAssert.equal(stop.pollUnsafe(), undefined);
        NodeAssert.equal(duplicate.pollUnsafe(), undefined);
        NodeAssert.equal(state.promptCalls.length, 1);
        NodeAssert.deepEqual(state.abortCalls, [root, "a", "b"]);
        release.resolve();
        yield* Fiber.join(stop);
        yield* Fiber.join(duplicate);
        NodeAssert.notEqual((yield* Fiber.join(next)).turnId, turn.turnId);
        state.abortChild = undefined;
        yield* adapter.stopSession(threadId);
        NodeAssert.deepEqual(state.abortCalls, [root, "a", "b", root, "a", "b"]);
      }),
  );

  it.effect(
    "reports child failures after visiting siblings and grandchildren, then permits a retry",
    () =>
      Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const threadId = asThreadId("stop-child-failure");
        const state = runtimeMock.state;
        state.createdSessionIds.push("root");
        state.parents
          .set("child", "root")
          .set("sibling", "root")
          .set("nested", "child")
          .set("foreign", "different");
        state.abortChild = async (id) => {
          if (id === "child") throw Error("child abort failed");
        };
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("opencode"),
          runtimeMode: "approval-required",
        });
        const turn = yield* adapter.sendTurn(prompt(threadId));
        const error = yield* Effect.flip(adapter.interruptTurn(threadId, turn.turnId));
        NodeAssert.match(error.message, /child abort failed/);
        NodeAssert.deepEqual([...state.abortCalls].sort(), ["child", "nested", "root", "sibling"]);
        state.abortChild = undefined;
        yield* adapter.interruptTurn(threadId, turn.turnId);
        NodeAssert.equal(state.abortCalls.length, 8);
        yield* adapter.stopSession(threadId);
      }),
  );

  it.effect("bounds concurrent child stops and ignores a child already removed by OpenCode", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("stop-child-limit");
      const state = runtimeMock.state;
      state.createdSessionIds.push("root");
      for (let i = 0; i < 20; i++) state.parents.set("child-" + i, "root");
      let live = 0,
        peak = 0;
      const ready = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      state.abortChild = async (id) => {
        if (id === "root") return;
        peak = Math.max(peak, ++live);
        if (live === 8) ready.resolve();
        await release.promise;
        live--;
        if (id === "child-2")
          throw Error("not found", { cause: { status: 404, body: { name: "NotFoundError" } } });
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "approval-required",
      });
      const turn = yield* adapter.sendTurn(prompt(threadId));
      const stop = yield* adapter.interruptTurn(threadId, turn.turnId).pipe(Effect.forkChild);
      yield* Effect.promise(() => ready.promise);
      yield* advanceTestClock(1);
      release.resolve();
      yield* Fiber.join(stop);
      NodeAssert.equal(peak, 8);
      NodeAssert.equal(state.abortCalls.length, 21);
      yield* adapter.stopSession(threadId);
    }),
  );
  it.effect("shares a stop, holds the next send, and never steers into an interrupted turn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("stop-twice");
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      runtimeMock.state.onAbort = async () => {
        started.resolve();
        await release.promise;
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "approval-required",
      });
      NodeAssert.ok(
        Exit.hasInterrupts(
          yield* Effect.exit(adapter.sendTurn(prompt(threadId), Effect.interrupt)),
        ),
      );
      NodeAssert.ok((yield* adapter.listSessions()).every((s) => s.activeTurnId === undefined));
      const turn = yield* adapter.sendTurn(prompt(threadId));
      const stop = yield* adapter.interruptTurn(threadId, turn.turnId).pipe(Effect.forkChild);
      yield* Effect.promise(() => started.promise);
      const duplicate = yield* adapter.interruptTurn(threadId, turn.turnId).pipe(Effect.forkChild);
      const next = yield* adapter
        .sendTurn({ ...prompt(threadId), input: "next" })
        .pipe(Effect.forkChild);
      yield* advanceTestClock(1);
      const stops = runtimeMock.state.abortCalls.length;
      const sends = runtimeMock.state.promptCalls.length;
      release.resolve();
      yield* Fiber.join(stop);
      yield* Fiber.join(duplicate);
      const fresh = yield* Fiber.join(next);
      NodeAssert.equal(stops, 1);
      NodeAssert.equal(sends, 1);
      NodeAssert.notEqual(fresh.turnId, turn.turnId);
      yield* adapter.interruptTurn(threadId, turn.turnId);
      NodeAssert.equal(runtimeMock.state.abortCalls.length, 1);
      NodeAssert.equal(
        (yield* adapter.listSessions()).find((s) => s.threadId === threadId)?.activeTurnId,
        fresh.turnId,
      );
      yield* adapter.stopSession(threadId);
    }),
  );

  for (const target of ["root", "child"]) {
    it.effect(
      `keeps the active turn on ${target} abort timeout, fails waiting sends and lets a retry stop it`,
      () =>
        Effect.gen(function* () {
          const adapter = yield* OpenCodeAdapter;
          const threadId = asThreadId("abort-timeout");
          runtimeMock.state.createdSessionIds.push("root");
          runtimeMock.state.parents.set("child", "root");
          yield* adapter.startSession({
            threadId,
            provider: ProviderDriverKind.make("opencode"),
            runtimeMode: "approval-required",
          });
          const turn = yield* adapter.sendTurn(prompt(threadId));
          const started = Promise.withResolvers<AbortSignal | undefined>();
          runtimeMock.state.abortChild = async (id, signal) => {
            if (id !== target) return;
            started.resolve(signal);
            await new Promise<void>((resolve) =>
              signal?.addEventListener("abort", () => resolve(), { once: true }),
            );
          };
          const stop = yield* adapter
            .interruptTurn(threadId, turn.turnId)
            .pipe(Effect.result, Effect.forkChild);
          const signal = yield* Effect.promise(() => started.promise);
          const next = yield* adapter
            .sendTurn({ ...prompt(threadId), input: "wait" })
            .pipe(Effect.result, Effect.forkChild);
          yield* advanceTestClock(10_001);
          runtimeMock.state.abortChild = undefined;
          NodeAssert.deepEqual(runtimeMock.state.abortCalls, ["root", "child"]);
          NodeAssert.equal(signal?.aborted, true);
          NodeAssert.equal((yield* Fiber.join(stop))._tag, "Failure");
          NodeAssert.equal((yield* Fiber.join(next))._tag, "Failure");
          NodeAssert.equal(runtimeMock.state.promptCalls.length, 1);
          NodeAssert.equal(
            (yield* adapter.listSessions()).find((s) => s.threadId === threadId)?.activeTurnId,
            turn.turnId,
          );
          yield* adapter.interruptTurn(threadId, turn.turnId);
          const session = (yield* adapter.listSessions()).find((s) => s.threadId === threadId);
          NodeAssert.equal(session?.status, "ready");
          NodeAssert.equal(session?.activeTurnId, undefined);
          yield* adapter.stopSession(threadId);
        }),
    );
  }

  for (const succeeds of [true, false]) {
    it.effect(
      `defers idle while the abort is pending and settles once on ${succeeds ? "success" : "failure"}`,
      () =>
        Effect.gen(function* () {
          const adapter = yield* OpenCodeAdapter;
          const threadId = asThreadId("stop-idle-" + succeeds);
          const idle = Promise.withResolvers<unknown>();
          const started = Promise.withResolvers<void>();
          const finish = Promise.withResolvers<void>();
          runtimeMock.state.subscribedEvents = [idle.promise];
          runtimeMock.state.onAbort = async () => {
            started.resolve();
            await finish.promise;
            if (!succeeds) throw new Error("stop failed");
          };
          const events = yield* adapter.streamEvents.pipe(
            Stream.filter(
              (e) =>
                e.threadId === threadId &&
                (e.type === "turn.completed" || e.type === "turn.aborted"),
            ),
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* adapter.startSession({
            threadId,
            provider: ProviderDriverKind.make("opencode"),
            runtimeMode: "approval-required",
          });
          const turn = yield* adapter.sendTurn(prompt(threadId));
          const stop = yield* adapter
            .interruptTurn(threadId, turn.turnId)
            .pipe(Effect.result, Effect.forkChild);
          yield* Effect.promise(() => started.promise);
          idle.resolve({
            type: "session.status",
            properties: { sessionID: "http://127.0.0.1:9999/session", status: { type: "idle" } },
          });
          yield* advanceTestClock(1);
          NodeAssert.equal(events.pollUnsafe(), undefined);
          finish.resolve();
          NodeAssert.equal((yield* Fiber.join(stop))._tag, succeeds ? "Success" : "Failure");
          yield* advanceTestClock(1);
          NodeAssert.ok(events.pollUnsafe());
          const end = Array.from(yield* Fiber.join(events))[0];
          NodeAssert.equal(end?.type, succeeds ? "turn.aborted" : "turn.completed");
          if (end?.type === "turn.aborted") NodeAssert.equal(end.payload.interruptedByUser, true);
          runtimeMock.state.onAbort = undefined;
          yield* adapter.stopSession(threadId);
        }),
    );
  }

  it.effect("cancels an unacknowledged prompt when its turn is interrupted", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("interrupt-submit");
      const started = Promise.withResolvers<AbortSignal | undefined>();
      const release = Promise.withResolvers<void>();
      runtimeMock.state.onPrompt = async (signal) => {
        started.resolve(signal);
        await release.promise;
      };
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "full-access",
      });
      const request = yield* adapter
        .sendTurn(prompt(threadId))
        .pipe(Effect.result, Effect.forkChild);
      const signal = yield* Effect.promise(() => started.promise);
      yield* adapter.interruptTurn(threadId);
      yield* advanceTestClock(1);
      const settled = request.pollUnsafe();
      release.resolve();
      NodeAssert.equal(signal?.aborted, true);
      NodeAssert.ok(settled);
      NodeAssert.equal((yield* Fiber.join(request))._tag, "Failure");
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("steers a running turn instead of opening a new one on mid-turn sendTurn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer");
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId,
        input: "run 5 commands",
        modelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        },
      });

      yield* adapter.interruptTurn(threadId, TurnId.make("previous-turn"));
      NodeAssert.equal(runtimeMock.state.abortCalls.length, 0);

      // Steer: OpenCode queues the prompt into the busy session, so the
      // active turn id is reused instead of opening a new turn.
      const steeredTurn = yield* adapter.sendTurn({
        threadId,
        input: "actually run 15",
        modelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        },
      });
      NodeAssert.equal(String(steeredTurn.turnId), String(turn.turnId));

      const sessions = yield* adapter.listSessions();
      const session = sessions.find((entry) => entry.threadId === threadId);
      NodeAssert.equal(session?.status, "running");
      NodeAssert.equal(String(session?.activeTurnId), String(turn.turnId));
      NodeAssert.equal(runtimeMock.state.promptCalls.length, 2);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps the running turn when a steer prompt fails", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer-failure");
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId,
        input: "run 5 commands",
        modelSelection: {
          instanceId: ProviderInstanceId.make("opencode"),
          model: "openai/gpt-5",
        },
      });

      runtimeMock.state.promptAsyncError = new Error("steer failed");
      const error = yield* adapter
        .sendTurn({
          threadId,
          input: "actually run 15",
          modelSelection: {
            instanceId: ProviderInstanceId.make("opencode"),
            model: "openai/gpt-5",
          },
        })
        .pipe(Effect.flip);

      // The original turn keeps running — only the steer prompt failed.
      NodeAssert.equal(error._tag, "ProviderAdapterRequestError");
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((entry) => entry.threadId === threadId);
      NodeAssert.equal(session?.status, "running");
      NodeAssert.equal(String(session?.activeTurnId), String(turn.turnId));
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("does not let an old idle status complete a successful steer", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer-idle-admission");
      const busyBeforeSteer = Promise.withResolvers<unknown>();
      const idleBeforeSteer = Promise.withResolvers<unknown>();
      const idleAfterSteer = Promise.withResolvers<unknown>();
      const statusStarted = Promise.withResolvers<void>();
      const statusRelease = Promise.withResolvers<void>();
      const steerStarted = Promise.withResolvers<void>();
      const steerRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [
        busyBeforeSteer.promise,
        idleBeforeSteer.promise,
        idleAfterSteer.promise,
      ];
      runtimeMock.state.sessionStatusImplementation = async () => {
        statusStarted.resolve(undefined);
        await statusRelease.promise;
        return { data: {} };
      };
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 3) {
          steerStarted.resolve(undefined);
          await steerRelease.promise;
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start the next turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyBeforeSteer.resolve({
        id: "evt-busy-before-steer",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleBeforeSteer.resolve({
        id: "evt-idle-before-steer",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => statusStarted.promise);
      const steerFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Add one more task",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => steerStarted.promise);
      statusRelease.resolve(undefined);
      steerRelease.resolve(undefined);
      yield* Fiber.join(steerFiber);

      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "running");
      NodeAssert.equal(session?.activeTurnId, activeTurn.turnId);

      idleAfterSteer.resolve({
        id: "evt-idle-after-steer",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("waits for steer admission before accepting the only idle event", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer-admission-only-idle");
      runtimeMock.state.autoPromptEcho = false;
      const firstUserMessageEvent = Promise.withResolvers<unknown>();
      const staleIdleEvent = Promise.withResolvers<unknown>();
      const userMessageEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const steerStarted = Promise.withResolvers<void>();
      const steerRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [
        firstUserMessageEvent.promise,
        staleIdleEvent.promise,
        userMessageEvent.promise,
        idleEvent.promise,
      ];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 2) {
          steerStarted.resolve(undefined);
          await steerRelease.promise;
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start work",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const steerFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Add another task",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => steerStarted.promise);
      const firstMessageId = (runtimeMock.state.promptCalls[0] as { messageID?: string }).messageID;
      const steerMessageId = (runtimeMock.state.promptCalls[1] as { messageID?: string }).messageID;
      NodeAssert.match(firstMessageId ?? "", /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      NodeAssert.match(steerMessageId ?? "", /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      firstUserMessageEvent.resolve({
        id: "evt-delayed-first-user-message",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: firstMessageId, role: "user" },
        },
      });
      staleIdleEvent.resolve({
        id: "evt-stale-idle-during-steer",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      userMessageEvent.resolve({
        id: "evt-steer-user-message",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: steerMessageId, role: "user" },
        },
      });
      idleEvent.resolve({
        id: "evt-only-idle-during-steer",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.yieldNow;
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls, 0);
      steerRelease.resolve(undefined);
      yield* Fiber.join(steerFiber);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls > 0, true);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps steer admission until its user message arrives after prompt acceptance", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer-message-after-acceptance");
      runtimeMock.state.autoPromptEcho = false;
      const firstUserMessageEvent = Promise.withResolvers<unknown>();
      const staleIdleEvent = Promise.withResolvers<unknown>();
      const steerUserMessageEvent = Promise.withResolvers<unknown>();
      const validIdleEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.subscribedEvents = [
        firstUserMessageEvent.promise,
        staleIdleEvent.promise,
        steerUserMessageEvent.promise,
        validIdleEvent.promise,
      ];

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start work",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const firstMessageId = (runtimeMock.state.promptCalls[0] as { messageID?: string }).messageID;
      firstUserMessageEvent.resolve({
        id: "evt-first-user-message-before-steer",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: firstMessageId, role: "user" },
        },
      });
      yield* Effect.yieldNow;

      yield* adapter.sendTurn({
        threadId,
        input: "Add another task",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const steerMessageId = (runtimeMock.state.promptCalls[1] as { messageID?: string }).messageID;

      staleIdleEvent.resolve({
        id: "evt-stale-idle-after-steer-acceptance",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.yieldNow;
      const sessionsAfterStaleIdle = yield* adapter.listSessions();
      const sessionAfterStaleIdle = sessionsAfterStaleIdle.find(
        (candidate) => candidate.threadId === threadId,
      );
      NodeAssert.equal(sessionAfterStaleIdle?.status, "running");
      NodeAssert.equal(sessionAfterStaleIdle?.activeTurnId, activeTurn.turnId);

      steerUserMessageEvent.resolve({
        id: "evt-steer-user-message-after-acceptance",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: steerMessageId, role: "user" },
        },
      });
      validIdleEvent.resolve({
        id: "evt-valid-idle-after-steer-message",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("recovers steer admission when reconnect happens before prompt acceptance", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-steer-reconnect-before-acceptance");
      const firstUserMessageEvent = Promise.withResolvers<unknown>();
      const reconnectEvent = Promise.withResolvers<unknown>();
      const steerStarted = Promise.withResolvers<void>();
      const steerRelease = Promise.withResolvers<void>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [firstUserMessageEvent.promise, reconnectEvent.promise];
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 2) {
          steerStarted.resolve(undefined);
          await steerRelease.promise;
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start work",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const firstMessageId = (runtimeMock.state.promptCalls[0] as { messageID?: string }).messageID;
      firstUserMessageEvent.resolve({
        id: "evt-first-user-before-reconnect-steer",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: firstMessageId, role: "user" },
        },
      });
      yield* Effect.yieldNow;

      const steerFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Add another task",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => steerStarted.promise);
      const steerMessageId = (runtimeMock.state.promptCalls[1] as { messageID?: string }).messageID;
      NodeAssert.ok(steerMessageId);
      runtimeMock.state.messages.push({
        info: { id: steerMessageId, role: "user" },
        parts: [],
      });
      runtimeMock.state.messageFailures = 1;
      reconnectEvent.resolve({
        id: "evt-reconnected-during-steer",
        type: "server.connected",
        properties: {},
      });
      yield* Effect.yieldNow;

      steerRelease.resolve(undefined);
      yield* Fiber.join(steerFiber);
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      NodeAssert.equal(
        runtimeMock.state.messageCalls.filter((call) => call.messageID === steerMessageId).length,
        2,
      );
      const abortCallsAfterCompletion = runtimeMock.state.abortCalls.length;
      yield* adapter.interruptTurn(threadId, activeTurn.turnId);
      NodeAssert.equal(runtimeMock.state.abortCalls.length, abortCallsAfterCompletion);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("resolves admission without a prompt echo when busy and idle still arrive", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-admission-without-echo");
      const busyEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [busyEvent.promise, idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });
      runtimeMock.state.promptAsyncImplementation = async () => {
        const prompt = runtimeMock.state.promptCalls.at(-1) as { messageID?: string } | undefined;
        if (prompt?.messageID) {
          runtimeMock.state.messages.push({
            info: { id: prompt.messageID, role: "user" },
            parts: [],
          });
        }
      };

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId,
        input: "Run without an echo event",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-busy-without-echo",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleEvent.resolve({
        id: "evt-idle-without-echo",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* advanceTestClock(1_000);

      NodeAssert.equal(
        runtimeMock.state.messageCalls.some(
          (call) => call.messageID === runtimeMock.state.messages[0]?.info.id,
        ),
        true,
      );
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls > 0, true);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);
      NodeAssert.equal(turn.turnId !== undefined, true);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("uses polled busy status to admit output after a stopped turn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-polled-busy-after-stop");
      const firstUserMessageEvent = Promise.withResolvers<unknown>();
      const assistantMessageEvent = Promise.withResolvers<unknown>();
      const assistantPartEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const busyStatusPolled = Promise.withResolvers<void>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [
        firstUserMessageEvent.promise,
        assistantMessageEvent.promise,
        assistantPartEvent.promise,
        idleEvent.promise,
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter(
          (event) =>
            event.threadId === threadId &&
            (event.type === "content.delta" || event.type === "turn.completed"),
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const stoppedMessageId = (runtimeMock.state.promptCalls.at(-1) as { messageID: string })
        .messageID;
      firstUserMessageEvent.resolve({
        id: "evt-first-user-before-polled-busy-turn",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: stoppedMessageId, role: "user" },
        },
      });
      yield* Effect.yieldNow;
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);

      runtimeMock.state.sessionStatusCalls = 0;
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls === 1) {
          busyStatusPolled.resolve(undefined);
          return {
            data: { "http://127.0.0.1:9999/session": { type: "busy" as const } },
          };
        }
        return { data: {} };
      };
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Run without echo or busy events",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* Effect.promise(() => busyStatusPolled.promise);
      yield* Effect.yieldNow;

      assistantMessageEvent.resolve({
        id: "evt-assistant-after-polled-busy",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: "msg-assistant-after-polled-busy", role: "assistant" },
        },
      });
      assistantPartEvent.resolve({
        id: "evt-part-after-polled-busy",
        type: "message.part.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          part: {
            id: "part-after-polled-busy",
            sessionID: "http://127.0.0.1:9999/session",
            messageID: "msg-assistant-after-polled-busy",
            type: "text",
            text: "Visible output",
            time: { start: 1 },
          },
          time: 1,
        },
      });
      idleEvent.resolve({
        id: "evt-idle-after-polled-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      NodeAssert.deepEqual(
        events.map((event) => event.type),
        ["content.delta", "turn.completed"],
      );
      const delta = events[0];
      if (delta?.type === "content.delta") {
        NodeAssert.equal(delta.payload.delta, "Visible output");
      }
      NodeAssert.equal(events[1]?.turnId, activeTurn.turnId);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("ignores a stale admission status response after the next turn starts", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-stale-admission-status-after-stop");
      const idleEvent = Promise.withResolvers<unknown>();
      const userMessageEvent = Promise.withResolvers<unknown>();
      const staleStatusStarted = Promise.withResolvers<void>();
      const staleStatusRelease = Promise.withResolvers<void>();
      const staleStatusReturned = Promise.withResolvers<void>();
      const activePromptStarted = Promise.withResolvers<void>();
      const activePromptRelease = Promise.withResolvers<void>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [idleEvent.promise, userMessageEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls === 1) {
          staleStatusStarted.resolve(undefined);
          await staleStatusRelease.promise;
          staleStatusReturned.resolve(undefined);
          return {
            data: { "http://127.0.0.1:9999/session": { type: "busy" as const } },
          };
        }
        return { data: {} };
      };
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 2) {
          activePromptStarted.resolve(undefined);
          await activePromptRelease.promise;
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop while status is pending",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* Effect.promise(() => staleStatusStarted.promise);
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);

      const activeTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Start while the old status is pending",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => activePromptStarted.promise);
      const activeMessageId = (runtimeMock.state.promptCalls.at(-1) as { messageID: string })
        .messageID;

      staleStatusRelease.resolve(undefined);
      yield* Effect.promise(() => staleStatusReturned.promise);
      for (let index = 0; index < 2; index += 1) {
        yield* Effect.yieldNow;
      }
      idleEvent.resolve({
        id: "evt-idle-after-stale-admission-status",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      for (let index = 0; index < 4; index += 1) {
        yield* Effect.yieldNow;
      }
      NodeAssert.equal(activeTurnFiber.pollUnsafe(), undefined);
      NodeAssert.equal(completedFiber.pollUnsafe(), undefined);
      const sessionsBeforeAcceptance = yield* adapter.listSessions();
      const sessionBeforeAcceptance = sessionsBeforeAcceptance.find(
        (candidate) => candidate.threadId === threadId,
      );
      NodeAssert.equal(sessionBeforeAcceptance?.status, "running");
      NodeAssert.notEqual(sessionBeforeAcceptance?.activeTurnId, stoppedTurn.turnId);

      userMessageEvent.resolve({
        id: "evt-user-after-stale-admission-status",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: activeMessageId, role: "user" },
        },
      });
      yield* Effect.yieldNow;
      activePromptRelease.resolve(undefined);
      const activeTurn = yield* Fiber.join(activeTurnFiber);
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reconciles a sole idle when the matching prompt echo arrives later", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-before-delayed-echo");
      const idleEvent = Promise.withResolvers<unknown>();
      const userMessageEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [idleEvent.promise, userMessageEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId,
        input: "Finish before the echo arrives",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const messageId = (runtimeMock.state.promptCalls[0] as { messageID?: string }).messageID;
      idleEvent.resolve({
        id: "evt-idle-before-delayed-echo",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      userMessageEvent.resolve({
        id: "evt-delayed-matching-echo",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: messageId, role: "user" },
        },
      });
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, turn.turnId);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reconciles the only idle after a stopped turn when the prompt echo is missing", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-only-without-echo-after-stop");
      const idleEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });
      runtimeMock.state.promptAsyncImplementation = async () => {
        const prompt = runtimeMock.state.promptCalls.at(-1) as { messageID?: string } | undefined;
        if (prompt?.messageID) {
          runtimeMock.state.messages.push({
            info: { id: prompt.messageID, role: "user" },
            parts: [],
          });
        }
      };

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Run after the stop",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const activeMessageId = (
        runtimeMock.state.promptCalls.at(-1) as { messageID?: string } | undefined
      )?.messageID;
      idleEvent.resolve({
        id: "evt-only-idle-without-echo-after-stop",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* advanceTestClock(1_000);

      NodeAssert.equal(
        runtimeMock.state.messageCalls.some((call) => call.messageID === activeMessageId),
        true,
      );
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls > 0, true);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);
      NodeAssert.notEqual(activeTurn.turnId, stoppedTurn.turnId);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("reconciles a sole idle after a stop when the exact prompt echo arrives", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-before-exact-echo-after-stop");
      const idleEvent = Promise.withResolvers<unknown>();
      const userMessageEvent = Promise.withResolvers<unknown>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [idleEvent.promise, userMessageEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Run after the stop",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const activeMessageId = (
        runtimeMock.state.promptCalls.at(-1) as { messageID?: string } | undefined
      )?.messageID;
      idleEvent.resolve({
        id: "evt-only-idle-before-exact-echo-after-stop",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.yieldNow;
      const sessionsBeforeEcho = yield* adapter.listSessions();
      const sessionBeforeEcho = sessionsBeforeEcho.find(
        (candidate) => candidate.threadId === threadId,
      );
      NodeAssert.equal(sessionBeforeEcho?.status, "running");
      NodeAssert.equal(sessionBeforeEcho?.activeTurnId, activeTurn.turnId);

      userMessageEvent.resolve({
        id: "evt-exact-prompt-echo-after-stop",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: activeMessageId, role: "user" },
        },
      });
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("recovers an idle before the exact prompt echo while acceptance is held", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-and-echo-before-acceptance-after-stop");
      const idleEvent = Promise.withResolvers<unknown>();
      const userMessageEvent = Promise.withResolvers<unknown>();
      const activePromptStarted = Promise.withResolvers<void>();
      const activePromptRelease = Promise.withResolvers<void>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [idleEvent.promise, userMessageEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 2) {
          activePromptStarted.resolve(undefined);
          await activePromptRelease.promise;
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);

      const activeTurnFiber = yield* adapter
        .sendTurn({
          threadId,
          input: "Run after the stop",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => activePromptStarted.promise);
      const activeMessageId = (runtimeMock.state.promptCalls.at(-1) as { messageID: string })
        .messageID;
      idleEvent.resolve({
        id: "evt-idle-before-held-prompt-acceptance",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.yieldNow;
      userMessageEvent.resolve({
        id: "evt-exact-echo-before-held-prompt-acceptance",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: activeMessageId, role: "user" },
        },
      });
      yield* Effect.yieldNow;
      NodeAssert.equal(activeTurnFiber.pollUnsafe(), undefined);

      activePromptRelease.resolve(undefined);
      const activeTurn = yield* Fiber.join(activeTurnFiber);
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "ready");
      NodeAssert.equal(session?.activeTurnId, undefined);

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("restores idle reconciliation after a steer prompt fails", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-failed-steer-idle");
      const busyEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const firstStatusStarted = Promise.withResolvers<void>();
      const firstStatusRelease = Promise.withResolvers<void>();
      const steerStarted = Promise.withResolvers<void>();
      const steerRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [busyEvent.promise, idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls === 1) {
          firstStatusStarted.resolve(undefined);
          await firstStatusRelease.promise;
        }
        return { data: {} };
      };
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 3) {
          steerStarted.resolve(undefined);
          await steerRelease.promise;
          throw new Error("steer failed");
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "Stop this turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start the next turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-failed-steer-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleEvent.resolve({
        id: "evt-failed-steer-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => firstStatusStarted.promise);
      const steerFiber = yield* Effect.exit(
        adapter.sendTurn({
          threadId,
          input: "This steer fails",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        }),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => steerStarted.promise);
      firstStatusRelease.resolve(undefined);
      steerRelease.resolve(undefined);
      const steerExit = yield* Fiber.join(steerFiber);
      NodeAssert.equal(Exit.isFailure(steerExit), true);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls, 2);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("accepts the only idle event after a steer fails before creating its message", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-failed-steer-admission-idle");
      const idleEvent = Promise.withResolvers<unknown>();
      const steerStarted = Promise.withResolvers<void>();
      const steerRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => ({ data: {} });
      runtimeMock.state.promptAsyncImplementation = async () => {
        if (runtimeMock.state.promptCalls.length === 2) {
          steerStarted.resolve(undefined);
          await steerRelease.promise;
          throw new Error("steer failed before message creation");
        }
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Start work",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const steerFiber = yield* Effect.exit(
        adapter.sendTurn({
          threadId,
          input: "This steer fails",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "opencode/kimi-k3",
          ),
        }),
      ).pipe(Effect.forkChild);
      yield* Effect.promise(() => steerStarted.promise);
      idleEvent.resolve({
        id: "evt-idle-during-failed-admission",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      steerRelease.resolve(undefined);
      NodeAssert.equal(Exit.isFailure(yield* Fiber.join(steerFiber)), true);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("rechecks a newer idle after an older status call returns busy", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-newer-idle-during-status");
      const busyEvent = Promise.withResolvers<unknown>();
      const staleIdle = Promise.withResolvers<unknown>();
      const realIdle = Promise.withResolvers<unknown>();
      const statusStarted = Promise.withResolvers<void>();
      const statusRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [busyEvent.promise, staleIdle.promise, realIdle.promise];
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls === 1) {
          statusStarted.resolve(undefined);
          await statusRelease.promise;
          return {
            data: { "http://127.0.0.1:9999/session": { type: "busy" as const } },
          };
        }
        return { data: {} };
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const firstTurn = yield* adapter.sendTurn({
        threadId,
        input: "First turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, firstTurn.turnId);
      const secondTurn = yield* adapter.sendTurn({
        threadId,
        input: "Second turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-new-turn-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      staleIdle.resolve({
        id: "evt-old-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => statusStarted.promise);
      realIdle.resolve({
        id: "evt-new-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      statusRelease.resolve(undefined);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, secondTurn.turnId);
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls, 2);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("completes after transient status failures without another idle event", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-status-retry");
      const busyEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const failuresObserved = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [busyEvent.promise, idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls <= 2) {
          if (runtimeMock.state.sessionStatusCalls === 2) {
            failuresObserved.resolve(undefined);
          }
          throw new Error("status failed");
        }
        return { data: {} };
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const firstTurn = yield* adapter.sendTurn({
        threadId,
        input: "First turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, firstTurn.turnId);
      const secondTurn = yield* adapter.sendTurn({
        threadId,
        input: "Second turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-retry-turn-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleEvent.resolve({
        id: "evt-retry-turn-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => failuresObserved.promise);
      yield* advanceTestClock(250);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, secondTurn.turnId);
      NodeAssert.equal(runtimeMock.state.sessionStatusCalls, 3);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps idle reconciliation after a delayed abort from the stopped turn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-stale-abort-during-idle-check");
      const busyEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const staleAbortEvent = Promise.withResolvers<unknown>();
      const statusStarted = Promise.withResolvers<void>();
      const statusRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [
        busyEvent.promise,
        idleEvent.promise,
        staleAbortEvent.promise,
      ];
      runtimeMock.state.sessionStatusImplementation = async () => {
        statusStarted.resolve(undefined);
        await statusRelease.promise;
        return { data: {} };
      };

      const completedFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId && event.type === "turn.completed"),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "First turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Second turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-stale-abort-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleEvent.resolve({
        id: "evt-stale-abort-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => statusStarted.promise);
      staleAbortEvent.resolve({
        id: "evt-delayed-old-abort",
        type: "session.error",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          error: { name: "MessageAbortedError", data: { message: "Aborted" } },
        },
      });
      statusRelease.resolve(undefined);

      const completed = Option.getOrUndefined(
        yield* Fiber.join(completedFiber).pipe(Effect.timeout("1 second")),
      );
      NodeAssert.equal(completed?.turnId, activeTurn.turnId);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps the newer turn running while status lookup keeps failing", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-idle-status-permanent-failure");
      const busyEvent = Promise.withResolvers<unknown>();
      const idleEvent = Promise.withResolvers<unknown>();
      const firstAttemptFailed = Promise.withResolvers<void>();
      const retryAttemptFailed = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [busyEvent.promise, idleEvent.promise];
      runtimeMock.state.sessionStatusImplementation = async () => {
        if (runtimeMock.state.sessionStatusCalls === 2) {
          firstAttemptFailed.resolve(undefined);
        }
        if (runtimeMock.state.sessionStatusCalls === 4) {
          retryAttemptFailed.resolve(undefined);
        }
        throw new Error("status remains unavailable");
      };

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const stoppedTurn = yield* adapter.sendTurn({
        threadId,
        input: "First turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, stoppedTurn.turnId);
      const activeTurn = yield* adapter.sendTurn({
        threadId,
        input: "Second turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      busyEvent.resolve({
        id: "evt-permanent-failure-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      idleEvent.resolve({
        id: "evt-permanent-failure-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      yield* Effect.promise(() => firstAttemptFailed.promise);
      yield* advanceTestClock(250);
      yield* Effect.promise(() => retryAttemptFailed.promise);

      const sessions = yield* adapter.listSessions();
      const session = sessions.find((candidate) => candidate.threadId === threadId);
      NodeAssert.equal(session?.status, "running");
      NodeAssert.equal(session?.activeTurnId, activeTurn.turnId);
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("ignores delayed stop events around the next turn startup", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-delayed-interrupt-events");
      const staleIdleBeforeBusy = Promise.withResolvers<unknown>();
      const nextBusy = Promise.withResolvers<unknown>();
      const nextUserMessage = Promise.withResolvers<unknown>();
      const staleAbort = Promise.withResolvers<unknown>();
      const staleIdle = Promise.withResolvers<unknown>();
      const secondStaleIdle = Promise.withResolvers<unknown>();
      const nextIdle = Promise.withResolvers<unknown>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.subscribedEvents = [
        staleIdleBeforeBusy.promise,
        nextBusy.promise,
        nextUserMessage.promise,
        staleAbort.promise,
        staleIdle.promise,
        secondStaleIdle.promise,
        nextIdle.promise,
      ];

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(6),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const firstTurn = yield* adapter.sendTurn({
        threadId,
        input: "First turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      yield* adapter.interruptTurn(threadId, firstTurn.turnId);
      const secondTurn = yield* adapter.sendTurn({
        threadId,
        input: "Second turn",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });
      const secondMessageId = (runtimeMock.state.promptCalls.at(-1) as { messageID: string })
        .messageID;

      staleIdleBeforeBusy.resolve({
        id: "evt-delayed-idle-before-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      for (let index = 0; index < 2; index += 1) {
        yield* Effect.yieldNow;
      }
      const sessionsBeforeBusy = yield* adapter.listSessions();
      const sessionBeforeBusy = sessionsBeforeBusy.find(
        (candidate) => candidate.threadId === threadId,
      );
      NodeAssert.equal(sessionBeforeBusy?.status, "running");
      NodeAssert.equal(sessionBeforeBusy?.activeTurnId, secondTurn.turnId);

      runtimeMock.state.sessionStatus = "busy";
      nextBusy.resolve({
        id: "evt-next-busy",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "busy" },
        },
      });
      nextUserMessage.resolve({
        id: "evt-next-user-message",
        type: "message.updated",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          info: { id: secondMessageId, role: "user" },
        },
      });
      staleAbort.resolve({
        id: "evt-delayed-abort",
        type: "session.error",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          error: { name: "MessageAbortedError", data: { message: "Aborted" } },
        },
      });
      staleIdle.resolve({
        id: "evt-delayed-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      secondStaleIdle.resolve({
        id: "evt-second-delayed-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });
      for (let index = 0; index < 4; index += 1) {
        yield* Effect.yieldNow;
      }

      const sessionsBeforeRealIdle = yield* adapter.listSessions();
      const sessionBeforeRealIdle = sessionsBeforeRealIdle.find(
        (candidate) => candidate.threadId === threadId,
      );
      NodeAssert.equal(sessionBeforeRealIdle?.status, "running");
      NodeAssert.equal(sessionBeforeRealIdle?.activeTurnId, secondTurn.turnId);

      runtimeMock.state.sessionStatus = "idle";
      nextIdle.resolve({
        id: "evt-next-idle",
        type: "session.status",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          status: { type: "idle" },
        },
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      NodeAssert.deepEqual(
        events
          .filter(
            (event) =>
              event.type === "turn.completed" ||
              event.type === "turn.aborted" ||
              event.type === "runtime.error",
          )
          .map((event) => ({ type: event.type, turnId: event.turnId })),
        [
          { type: "turn.aborted", turnId: firstTurn.turnId },
          { type: "turn.completed", turnId: secondTurn.turnId },
        ],
      );

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("serializes a new prompt behind failed admission cleanup", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("recovery-timeout");
      const release = Promise.withResolvers<void>();
      runtimeMock.state.autoPromptEcho = false;
      runtimeMock.state.onAbort = () => release.promise;
      yield* adapter.startSession({
        threadId,
        provider: ProviderDriverKind.make("opencode"),
        runtimeMode: "approval-required",
      });
      const original = yield* adapter.sendTurn(prompt(threadId));
      yield* advanceTestClock(5800);
      NodeAssert.equal(runtimeMock.state.abortCalls.length, 1);
      const next = yield* adapter.sendTurn(prompt(threadId)).pipe(Effect.forkChild);
      yield* advanceTestClock(1);
      const count = runtimeMock.state.promptCalls.length;
      runtimeMock.state.autoPromptEcho = true;
      runtimeMock.state.onAbort = undefined;
      release.resolve();
      const second = yield* Fiber.join(next);
      NodeAssert.equal(count, 1);
      NodeAssert.notEqual(second.turnId, original.turnId);
      NodeAssert.equal(
        (yield* adapter.listSessions()).find((session) => session.threadId === threadId)
          ?.activeTurnId,
        second.turnId,
      );
      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("keeps a genuine provider error visible during a pending user stop", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-interrupt-provider-error");
      const errorEvent = Promise.withResolvers<unknown>();
      const abortStarted = Promise.withResolvers<void>();
      const abortRelease = Promise.withResolvers<void>();
      runtimeMock.state.subscribedEvents = [errorEvent.promise];
      const childStarted = Promise.withResolvers<void>();
      const childRelease = Promise.withResolvers<void>();
      runtimeMock.state.parents.set("child", "http://127.0.0.1:9999/session");
      runtimeMock.state.abortChild = async (id) => {
        if (id === "child") {
          childStarted.resolve();
          await childRelease.promise;
          return;
        }
        abortStarted.resolve(undefined);
        await abortRelease.promise;
      };

      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(5),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId,
        input: "Keep working",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode"),
          "opencode/kimi-k3",
        ),
      });

      const interruptFiber = yield* adapter
        .interruptTurn(threadId, turn.turnId)
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => abortStarted.promise);
      errorEvent.resolve({
        id: "evt-provider-error-after-stop",
        type: "session.error",
        properties: {
          sessionID: "http://127.0.0.1:9999/session",
          error: {
            name: "APIError",
            data: { message: "Upstream failed", isRetryable: false },
          },
        },
      });
      yield* Effect.promise(() => childStarted.promise);
      NodeAssert.equal(interruptFiber.pollUnsafe(), undefined);
      abortRelease.resolve(undefined);
      childRelease.resolve();
      yield* Fiber.join(interruptFiber);

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      NodeAssert.deepEqual(
        events
          .filter(
            (event) =>
              event.type === "turn.completed" ||
              event.type === "turn.aborted" ||
              event.type === "runtime.error",
          )
          .map((event) => event.type),
        ["turn.completed", "runtime.error"],
      );
      const failed = events.find((event) => event.type === "turn.completed");
      NodeAssert.equal(
        failed?.type === "turn.completed" ? failed.payload.state : undefined,
        "failed",
      );

      yield* adapter.stopSession(threadId);
    }),
  );

  it.effect("passes agent and variant options for the adapter's bound custom instance id", () => {
    const instanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, { instanceId }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId: asThreadId("thread-custom-instance"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: asThreadId("thread-custom-instance"),
        input: "Fix it",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode_zen"),
          "anthropic/claude-sonnet-4-5",
          [
            { id: "agent", value: "github-copilot" },
            { id: "variant", value: "high" },
          ],
        ),
      });

      const { messageID, ...prompt } = runtimeMock.state.promptCalls.at(-1) as {
        messageID: string;
      };
      NodeAssert.match(messageID, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      NodeAssert.deepEqual(prompt, {
        sessionID: "http://127.0.0.1:9999/session",
        model: {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
        },
        agent: "github-copilot",
        variant: "high",
        parts: [{ type: "text", text: "Fix it" }],
      });
    }).pipe(Effect.provide(adapterLayer));
  });

  it.effect("uses the bound custom instance id for fallback sendTurn model selection", () => {
    const instanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, { instanceId }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-custom-instance-fallback-model");
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("opencode_zen"),
          "anthropic/claude-sonnet-4-5",
        ),
      });

      yield* adapter.sendTurn({
        threadId,
        input: "Fix it",
      });

      const { messageID, ...prompt } = runtimeMock.state.promptCalls.at(-1) as {
        messageID: string;
      };
      NodeAssert.match(messageID, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
      NodeAssert.deepEqual(prompt, {
        sessionID: "http://127.0.0.1:9999/session",
        model: {
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
        },
        parts: [{ type: "text", text: "Fix it" }],
      });
    }).pipe(Effect.provide(adapterLayer));
  });

  it.effect("rejects sendTurn model selections for another instance id", () => {
    const instanceId = ProviderInstanceId.make("opencode_zen");
    const adapterLayer = Layer.effect(
      OpenCodeAdapter,
      makeOpenCodeAdapter(openCodeAdapterTestSettings, { instanceId }),
    ).pipe(
      Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(providerSessionDirectoryTestLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-custom-instance-wrong-selection");
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const error = yield* adapter
        .sendTurn({
          threadId,
          input: "Fix it",
          modelSelection: createModelSelection(
            ProviderInstanceId.make("opencode"),
            "anthropic/claude-sonnet-4-5",
          ),
        })
        .pipe(Effect.flip);

      NodeAssert.equal(error._tag, "ProviderAdapterValidationError");
      if (error._tag !== "ProviderAdapterValidationError") {
        throw new Error("Unexpected error type");
      }
      NodeAssert.equal(
        error.issue,
        "OpenCode model selection is bound to instance 'opencode', expected 'opencode_zen'.",
      );
      NodeAssert.deepEqual(runtimeMock.state.promptCalls, []);
    }).pipe(Effect.provide(adapterLayer));
  });

  it.effect("reverts the full thread when rollback removes every assistant turn", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-rollback-all");
      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      runtimeMock.state.messages = [
        {
          info: { id: "assistant-1", role: "assistant" },
          parts: [],
        },
        {
          info: { id: "assistant-2", role: "assistant" },
          parts: [],
        },
      ];

      const snapshot = yield* adapter.rollbackThread(threadId, 2);

      NodeAssert.deepEqual(runtimeMock.state.revertCalls, [
        { sessionID: "http://127.0.0.1:9999/session" },
      ]);
      NodeAssert.deepEqual(snapshot.turns, []);
    }),
  );

  it.effect("appends raw assistant text deltas and reconciles part update snapshots", () =>
    Effect.sync(() => {
      const firstUpdate = mergeOpenCodeAssistantText(undefined, "Hello");
      const overlapDelta = appendOpenCodeAssistantTextDelta(firstUpdate.latestText, "lo world");
      const secondUpdate = mergeOpenCodeAssistantText(overlapDelta.nextText, "Hellolo world");
      const appendedUpdate = mergeOpenCodeAssistantText("Hello", "Hello world");
      const changedUpdate = mergeOpenCodeAssistantText("Hello world", "Hello there");
      const staleUpdate = mergeOpenCodeAssistantText("Hello world", "Hello");

      NodeAssert.deepEqual(
        [firstUpdate.deltaToEmit, overlapDelta.deltaToEmit, secondUpdate.deltaToEmit],
        ["Hello", "lo world", ""],
      );
      NodeAssert.equal(secondUpdate.latestText, "Hellolo world");
      NodeAssert.deepEqual(appendedUpdate, {
        latestText: "Hello world",
        deltaToEmit: " world",
      });
      NodeAssert.deepEqual(changedUpdate, {
        latestText: "Hello there",
        deltaToEmit: "there",
      });
      NodeAssert.deepEqual(staleUpdate, {
        latestText: "Hello world",
        deltaToEmit: "",
      });
    }),
  );

  it.effect("does not strip coincidental prefix overlap from OpenCode part deltas", () =>
    Effect.gen(function* () {
      const adapter = yield* OpenCodeAdapter;
      const threadId = asThreadId("thread-opencode-raw-delta");
      const part = {
        id: "part-raw-delta",
        sessionID: "http://127.0.0.1:9999/session",
        messageID: "msg-raw-delta",
        type: "text",
        text: "A B",
        time: { start: 1 },
      };
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            info: {
              id: "msg-raw-delta",
              role: "assistant",
            },
          },
        },
        {
          type: "message.part.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            part,
            time: 1,
          },
        },
        {
          type: "message.part.delta",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            messageID: "msg-raw-delta",
            partID: "part-raw-delta",
            field: "text",
            delta: "Bonus",
          },
        },
        {
          type: "message.part.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            part: {
              ...part,
              text: "A BBonus",
              time: { start: 1, end: 2 },
            },
            time: 2,
          },
        },
      ];
      const eventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.take(5),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        provider: ProviderDriverKind.make("opencode"),
        threadId,
        runtimeMode: "full-access",
      });

      const events = Array.from(yield* Fiber.join(eventsFiber).pipe(Effect.timeout("1 second")));
      const deltas = events.filter((event) => event.type === "content.delta");
      NodeAssert.deepEqual(
        deltas.map((event) => (event.type === "content.delta" ? event.payload.delta : "")),
        ["A B", "Bonus"],
      );
      NodeAssert.equal(events.at(-1)?.type, "item.completed");
      const completed = events.at(-1);
      if (completed?.type === "item.completed") {
        NodeAssert.equal(completed.payload.detail, "A BBonus");
      }
    }),
  );

  it.effect("writes provider-native observability records using the session thread id", () =>
    Effect.gen(function* () {
      const nativeEvents: Array<{
        readonly event?: {
          readonly provider?: string;
          readonly threadId?: string;
          readonly providerThreadId?: string;
          readonly type?: string;
        };
      }> = [];
      const nativeThreadIds: Array<string | null> = [];
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            info: {
              id: "msg-missing-session",
              role: "assistant",
            },
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/other-session",
            info: {
              id: "msg-other-session",
              role: "assistant",
            },
          },
        },
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            info: {
              id: "msg-native-log",
              role: "assistant",
            },
          },
        },
      ];

      const nativeEventLogger = {
        filePath: "memory://opencode-native-events",
        write: (event: unknown, threadId: ThreadId | null) => {
          nativeEvents.push(event as (typeof nativeEvents)[number]);
          nativeThreadIds.push(threadId ?? null);
          return Effect.void;
        },
        close: () => Effect.void,
      };

      const adapterLayer = Layer.effect(
        OpenCodeAdapter,
        makeOpenCodeAdapter(openCodeAdapterTestSettings, {
          nativeEventLogger,
        }),
      ).pipe(
        Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
        Layer.provideMerge(
          ServerSettingsService.layerTest({
            providers: {
              opencode: {
                binaryPath: "fake-opencode",
                serverUrl: "http://127.0.0.1:9999",
                serverPassword: "secret-password",
              },
            },
          }),
        ),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      const session = yield* Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        const started = yield* adapter.startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-native-log"),
          runtimeMode: "full-access",
        });
        yield* advanceTestClock(10);
        return started;
      }).pipe(Effect.provide(adapterLayer));

      NodeAssert.equal(session.threadId, "thread-native-log");
      NodeAssert.equal(nativeEvents.length, 1);
      NodeAssert.equal(
        nativeEvents.some((record) => record.event?.provider === "opencode"),
        true,
      );
      NodeAssert.equal(
        nativeEvents.some(
          (record) => record.event?.providerThreadId === "http://127.0.0.1:9999/session",
        ),
        true,
      );
      NodeAssert.equal(
        nativeEvents.some((record) => record.event?.threadId === "thread-native-log"),
        true,
      );
      NodeAssert.equal(
        nativeEvents.some((record) => record.event?.type === "message.updated"),
        true,
      );
      NodeAssert.equal(
        nativeThreadIds.every((threadId) => threadId === "thread-native-log"),
        true,
      );
    }),
  );

  it.effect("keeps the event pump alive when native event logging fails", () =>
    Effect.gen(function* () {
      runtimeMock.state.subscribedEvents = [
        {
          type: "message.updated",
          properties: {
            sessionID: "http://127.0.0.1:9999/session",
            info: {
              id: "msg-native-log-failure",
              role: "assistant",
            },
          },
        },
      ];

      const nativeEventLogger = {
        filePath: "memory://opencode-native-events",
        write: () => Effect.die(new Error("native log write failed")),
        close: () => Effect.void,
      };

      const adapterLayer = Layer.effect(
        OpenCodeAdapter,
        makeOpenCodeAdapter(openCodeAdapterTestSettings, {
          nativeEventLogger,
        }),
      ).pipe(
        Layer.provideMerge(Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble)),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
        Layer.provideMerge(
          ServerSettingsService.layerTest({
            providers: {
              opencode: {
                binaryPath: "fake-opencode",
                serverUrl: "http://127.0.0.1:9999",
                serverPassword: "secret-password",
              },
            },
          }),
        ),
        Layer.provideMerge(providerSessionDirectoryTestLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      // Capture closeCalls *inside* the provided layer scope: the adapter's
      // layer finalizer now tears down any live sessions when the layer
      // closes (which is exactly what we want for leak prevention), so
      // inspecting closeCalls after `Effect.provide` completes would observe
      // the teardown — not the behavior under test. We care that the event
      // pump kept the session alive while logging was failing.
      const { sessions, closeCallsDuringRun } = yield* Effect.gen(function* () {
        const adapter = yield* OpenCodeAdapter;
        yield* adapter.startSession({
          provider: ProviderDriverKind.make("opencode"),
          threadId: asThreadId("thread-native-log-failure"),
          runtimeMode: "full-access",
        });
        yield* advanceTestClock(10);
        return {
          sessions: yield* adapter.listSessions(),
          closeCallsDuringRun: [...runtimeMock.state.closeCalls],
        };
      }).pipe(Effect.provide(adapterLayer));

      NodeAssert.equal(sessions.length, 1);
      NodeAssert.equal(sessions[0]?.threadId, "thread-native-log-failure");
      NodeAssert.deepEqual(closeCallsDuringRun, []);
    }),
  );
});
