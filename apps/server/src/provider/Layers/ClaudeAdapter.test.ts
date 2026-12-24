// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  Options as ClaudeQueryOptions,
  PermissionMode,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  ApprovalRequestId,
  ClaudeSettings,
  EnvironmentId,
  ProviderDriverKind,
  ProviderItemId,
  ProviderRuntimeEvent,
  type RuntimeMode,
  RuntimeTaskId,
  ThreadId,
  TurnId,
  ProviderInstanceId,
} from "@notcodex/contracts";
import { HostProcessPlatform } from "@notcodex/shared/hostProcess";
import { ProviderNetwork } from "../ProviderNetwork.ts";
import { createModelSelection } from "@notcodex/shared/model";
import { assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { attachmentRelativePath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProviderAdapterProcessError, ProviderAdapterValidationError } from "../Errors.ts";
import type { ClaudeAdapterShape } from "../Services/ClaudeAdapter.ts";
import { makeClaudeAdapter, type ClaudeAdapterLiveOptions } from "./ClaudeAdapter.ts";
import { resolveClaudeContextWindow } from "./ClaudeProvider.ts";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

// Test-local service tag so the rest of the file can keep using `yield* ClaudeAdapter`.
class ClaudeAdapter extends Context.Service<ClaudeAdapter, ClaudeAdapterShape>()(
  "notcodex/provider/Layers/ClaudeAdapter.test/ClaudeAdapter",
) {}

class FakeClaudeQuery implements AsyncIterable<SDKMessage> {
  private readonly queue: Array<SDKMessage> = [];
  private readonly waiters: Array<{
    readonly resolve: (value: IteratorResult<SDKMessage>) => void;
    readonly reject: (reason: unknown) => void;
  }> = [];
  private done = false;
  private failure: unknown | undefined;

  public readonly setModelCalls: Array<string | undefined> = [];
  public readonly setPermissionModeCalls: Array<string> = [];
  public readonly setMaxThinkingTokensCalls: Array<number | null> = [];
  stopTask?: (id: string) => Promise<void>;
  backgroundTasks?: (id: string) => Promise<boolean>;
  public closeCalls = 0;
  interrupt?: () => Promise<void>;
  public closeError: unknown | undefined;

  emit(message: SDKMessage): void {
    if (this.done) {
      return;
    }
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value: message });
      return;
    }
    this.queue.push(message);
  }

  fail(cause: unknown): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.failure = cause;
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(cause);
    }
  }

  finish(): void {
    if (this.done) {
      return;
    }
    this.done = true;
    this.failure = undefined;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  applyFlagSettings?: (settings: object) => Promise<void>;
  setModel = async (model?: string): Promise<void> => {
    this.setModelCalls.push(model);
  };

  setPermissionMode = async (mode: PermissionMode): Promise<void> => {
    this.setPermissionModeCalls.push(mode);
  };

  readonly setMaxThinkingTokens = async (maxThinkingTokens: number | null): Promise<void> => {
    this.setMaxThinkingTokensCalls.push(maxThinkingTokens);
  };

  readonly close = (): void => {
    this.closeCalls += 1;
    if (this.closeError !== undefined) {
      throw this.closeError;
    }
    this.finish();
  };

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        if (this.queue.length > 0) {
          const value = this.queue.shift();
          if (value) {
            return Promise.resolve({
              done: false,
              value,
            });
          }
        }
        if (this.failure !== undefined) {
          const failure = this.failure;
          this.failure = undefined;
          return Promise.reject(failure);
        }
        if (this.done) {
          return Promise.resolve({
            done: true,
            value: undefined,
          });
        }
        return new Promise((resolve, reject) => {
          this.waiters.push({
            resolve,
            reject,
          });
        });
      },
    };
  }
}

function makeHarness(config?: {
  readonly environment?: NodeJS.ProcessEnv;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: ClaudeAdapterLiveOptions["nativeEventLogger"];
  readonly cwd?: string;
  readonly baseDir?: string;
  readonly claudeConfig?: Partial<ClaudeSettings>;
  readonly instanceId?: ProviderInstanceId;
}) {
  const query = new FakeClaudeQuery();
  let createInput:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
        readonly options: ClaudeQueryOptions;
      }
    | undefined;

  const adapterOptions: ClaudeAdapterLiveOptions = {
    ...(config?.environment ? { environment: config.environment } : {}),
    ...(config?.instanceId ? { instanceId: config.instanceId } : {}),
    createQuery: (input) => {
      createInput = input;
      return query;
    },
    ...(config?.nativeEventLogger
      ? {
          nativeEventLogger: config.nativeEventLogger,
        }
      : {}),
    ...(config?.nativeEventLogPath
      ? {
          nativeEventLogPath: config.nativeEventLogPath,
        }
      : {}),
  };

  return {
    layer: Layer.effect(
      ClaudeAdapter,
      Effect.gen(function* () {
        const claudeConfig = decodeClaudeSettings(config?.claudeConfig ?? {});
        return yield* makeClaudeAdapter(claudeConfig, adapterOptions);
      }),
    ).pipe(
      Layer.provideMerge(
        ServerConfig.layerTest(
          config?.cwd ?? "/tmp/claude-adapter-test",
          config?.baseDir ?? "/tmp",
        ),
      ),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    ),
    query,
    getLastCreateQueryInput: () => createInput,
  };
}

function makeDeterministicRandomService(seed = 0x1234_5678): {
  nextIntUnsafe: () => number;
  nextDoubleUnsafe: () => number;
} {
  let state = seed >>> 0;
  const nextIntUnsafe = (): number => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return state;
  };

  return {
    nextIntUnsafe,
    nextDoubleUnsafe: () => nextIntUnsafe() / 0x1_0000_0000,
  };
}

async function readFirstPromptText(
  input:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
      }
    | undefined,
): Promise<string | undefined> {
  const iterator = input?.prompt[Symbol.asyncIterator]();
  if (!iterator) {
    return undefined;
  }
  const next = await iterator.next();
  if (next.done) {
    return undefined;
  }
  if (typeof next.value.message.content === "string") {
    return next.value.message.content;
  }
  const content = next.value.message.content[0];
  if (!content || content.type !== "text") {
    return undefined;
  }
  return content.text;
}

async function readFirstPromptMessage(
  input:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
      }
    | undefined,
): Promise<SDKUserMessage | undefined> {
  const iterator = input?.prompt[Symbol.asyncIterator]();
  if (!iterator) {
    return undefined;
  }
  const next = await iterator.next();
  if (next.done) {
    return undefined;
  }
  return next.value;
}

/** Drains the first `count` queued prompts so consecutive turns can be compared. */
async function readPromptMessages(
  input:
    | {
        readonly prompt: AsyncIterable<SDKUserMessage>;
      }
    | undefined,
  count: number,
): Promise<Array<SDKUserMessage>> {
  const iterator = input?.prompt[Symbol.asyncIterator]();
  if (!iterator) {
    return [];
  }
  const messages: Array<SDKUserMessage> = [];
  while (messages.length < count) {
    const next = await iterator.next();
    if (next.done) {
      break;
    }
    messages.push(next.value);
  }
  return messages;
}

const THREAD_ID = ThreadId.make("thread-claude-1");
const RESUME_THREAD_ID = ThreadId.make("thread-claude-resume");

describe("ClaudeAdapterLive", () => {
  it.effect.each(["busy", "changed", "listener", "idle"] as const)(
    "rechecks the native session before a network refresh (%s)",
    (state) => {
      const harness = makeHarness();
      let address = "192.0.2.3";
      let listening = false;
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const input = {
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "approval-required" as const,
        };
        const session = yield* adapter.startSession(input);
        const check = adapter.shouldRefreshSession;
        assert.isDefined(check);
        assert.equal(yield* check(session), false);
        address = "192.0.2.4";
        assert.equal(yield* check(session), true);
        if (state === "busy")
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "started", attachments: [] });
        listening = state === "listener";
        let prepared = false;
        const result = yield* adapter
          .startSession({
            ...input,
            resumeCursor: session.resumeCursor,
            refreshIdleProgramAt:
              state === "changed" ? "2025-01-01T00:00:00.000Z" : session.updatedAt,
            prepareAfterRefresh: Effect.sync(() => {
              assert.equal(harness.query.closeCalls, 1);
              prepared = true;
            }),
          })
          .pipe(Effect.result);
        assert.equal(result._tag, state === "idle" ? "Success" : "Failure");
        assert.equal(prepared, state === "idle");
        assert.equal(harness.query.closeCalls, state === "idle" ? 1 : 0);
        if (result._tag === "Success") {
          assert.deepEqual(result.success.resumeCursor, session.resumeCursor);
          assert.equal(
            harness.getLastCreateQueryInput()?.options.resume,
            (session.resumeCursor as { resume: string }).resume,
          );
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
        Effect.provideService(HostProcessPlatform, "linux"),
        Effect.provideService(ProviderNetwork, {
          address: Effect.sync(() => address),
          interfaces: () => ({}),
          hasListener: async () => listening,
        }),
      );
    },
  );

  it.effect("returns validation error for non-claude provider on startSession", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("codex"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") {
        return;
      }
      assert.deepEqual(
        result.failure,
        new ProviderAdapterValidationError({
          provider: ProviderDriverKind.make("claudeAgent"),
          operation: "startSession",
          issue: "Expected provider 'claudeAgent' but received 'codex'.",
        }),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("retains Claude session startup causes without exposing their messages", () => {
    const cause = new Error("credential material that must remain in the cause chain");
    const layer = Layer.effect(
      ClaudeAdapter,
      Effect.gen(function* () {
        const claudeConfig = decodeClaudeSettings({});
        return yield* makeClaudeAdapter(claudeConfig, {
          createQuery: () => {
            throw cause;
          },
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const error = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.flip);

      assert.instanceOf(error, ProviderAdapterProcessError);
      assert.equal(error.detail, "Failed to start Claude runtime session.");
      assert.strictEqual(error.cause, cause);
      assert.notMatch(error.message, /credential material/u);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("derives bypass permission mode from full-access runtime policy", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.deepEqual(createInput?.options.settingSources, ["user", "project", "local"]);
      assert.equal(createInput?.options.permissionMode, "bypassPermissions");
      assert.equal(createInput?.options.allowDangerouslySkipPermissions, true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("loads Claude filesystem settings sources for SDK sessions", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.deepEqual(createInput?.options.settingSources, ["user", "project", "local"]);
      assert.equal(createInput?.options.permissionMode, undefined);
      assert.equal(createInput?.options.allowDangerouslySkipPermissions, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses bypass permissions for full-access claude sessions", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.permissionMode, "bypassPermissions");
      assert.equal(createInput?.options.allowDangerouslySkipPermissions, true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("merges --settings into one SDK settings object without dropping launch flags", () => {
    const harness = makeHarness({
      claudeConfig: {
        autoCompactWindow: "300000",
        launchArgs: `--chrome --settings '{"enabledPlugins":{"tools@shop": true},"autoCompactWindow":200000,"env":{"OTHER":"yes","CLAUDE_CODE_AUTO_COMPACT_WINDOW":"150k"}}'`,
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const options = harness.getLastCreateQueryInput()?.options;
      assert.deepEqual(options?.settings, {
        autoCompactWindow: 300000,
        env: { OTHER: "yes", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" },
        enabledPlugins: { "tools@shop": true },
      });
      assert.deepEqual(options?.extraArgs, { chrome: null });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
  it.effect("applies skill switches without replacing other Claude launch overrides", () => {
    const harness = makeHarness({
      claudeConfig: {
        launchArgs: `--settings '{"skillOverrides":{"review":"on","other":"name-only"}}'`,
      },
    });
    return Effect.gen(function* () {
      McpProviderSession.setMcpProviderSession({
        threadId: THREAD_ID,
        environmentId: EnvironmentId.make("local"),
        providerInstanceId: ProviderInstanceId.make("claude"),
        providerSessionId: "skill-session",
        endpoint: "http://localhost/mcp",
        authorizationHeader: "Bearer test",
        disabledSkills: ["review", "lint"],
      });
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      assert.deepEqual(harness.getLastCreateQueryInput()?.options.settings, {
        skillOverrides: { review: "off", other: "name-only", lint: "off" },
      });
    }).pipe(
      Effect.ensuring(Effect.sync(() => McpProviderSession.clearMcpProviderSession(THREAD_ID))),
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
  it.effect("rejects malformed launch settings without including the contents", () => {
    const harness = makeHarness({
      claudeConfig: { launchArgs: `--settings '{"env":{"SAMPLE":"private-value"}'` },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const result = yield* adapter
        .startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        })
        .pipe(Effect.result);
      if (result._tag !== "Failure") throw new Error("Invalid launch settings accepted");
      assert.match(result.failure.message, /--settings/);
      assert.notInclude(result.failure.message, "private-value");
      assert.equal(harness.getLastCreateQueryInput(), undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
  it.effect("passes the configured auto-compaction window to Claude", () => {
    const harness = makeHarness({ claudeConfig: { autoCompactWindow: "300000" } });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const options = harness.getLastCreateQueryInput()?.options;
      assert.deepEqual(options?.settings, {
        autoCompactWindow: 300000,
        env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" },
      });
      assert.deepEqual(options?.supportedDialogKinds, ["resume_return"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("forwards claude effort levels into query options", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
          [{ id: "effort", value: "max" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "max");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "keeps Claude tasks in the same thread across a fresh session without inheriting the old chat",
    () => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "notcodex-claude-tasks-"));
      const oldId = "550e8400-e29b-41d4-a716-446655440000";
      const source = NodePath.join(root, "tasks", oldId);
      const dest = NodePath.join(root, "tasks", THREAD_ID);
      NodeFS.mkdirSync(source, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "1.json"),
        JSON.stringify({ id: "1", subject: "Retain", status: "pending" }),
      );
      NodeFS.writeFileSync(NodePath.join(source, ".highwatermark"), "7");
      NodeFS.writeFileSync(NodePath.join(source, ".lock"), "not a task");
      const environment = { CLAUDE_CONFIG_DIR: root };
      const harness = makeHarness({ environment });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          freshWorkspace: true,
          previousClaudeTaskCursor: { resume: oldId },
        });
        const options = harness.getLastCreateQueryInput()?.options;
        assert.equal(options?.env?.CLAUDE_CODE_TASK_LIST_ID, THREAD_ID);
        assert.equal(options?.resume, undefined);
        assert.notEqual(options?.sessionId, oldId);
        assert.deepEqual(environment, { CLAUDE_CONFIG_DIR: root });
        assert.deepEqual(NodeFS.readdirSync(dest).sort(), [".highwatermark", "1.json"]);
        assert.equal(NodeFS.readFileSync(NodePath.join(dest, ".highwatermark"), "utf8"), "7");
        assert.ok(NodeFS.existsSync(NodePath.join(source, "1.json")));
      }).pipe(
        Effect.provide(harness.layer),
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true }))),
      );
    },
  );

  it.effect("honors a configured Claude task list instead of adopting session files", () => {
    const harness = makeHarness({
      environment: { CLAUDE_CODE_TASK_LIST_ID: "  deliberate-share  " },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      assert.equal(
        harness.getLastCreateQueryInput()?.options.env?.CLAUDE_CODE_TASK_LIST_ID,
        "deliberate-share",
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rejects delivery when Claude exits during the prompt claim", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const exited = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((e) => e.type === "session.exited"),
        Stream.runCollect,
        Effect.forkChild,
      );
      const claim = Effect.gen(function* () {
        harness.query.finish();
        yield* Fiber.join(exited);
      });
      const error = yield* Effect.flip(
        adapter.sendTurn({ threadId: THREAD_ID, input: "Build" }, claim),
      );
      assert.include(error.message, "session changed before delivery");
      assert.isFalse(yield* adapter.hasSession(THREAD_ID));
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("does not claim a prompt if the resumed Claude query exits during preparation", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const ready = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      harness.query.setPermissionMode = () => {
        ready.resolve();
        return proceed.promise;
      };
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
        resumeCursor: { resume: "550e8400-e29b-41d4-a716-446655440000" },
      });
      let offered = false;
      const send = yield* adapter
        .sendTurn(
          { threadId: THREAD_ID, input: "continue", interactionMode: "default" },
          Effect.sync(() => {
            offered = true;
          }),
        )
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => ready.promise);
      yield* adapter.stopSession(THREAD_ID);
      proceed.resolve();
      assert.equal((yield* Fiber.join(send))._tag, "Failure");
      assert.isFalse(offered);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "checks the interrupted Claude transcript and sends only one explicit resume prompt",
    () => {
      const root = NodeFS.realpathSync(
        NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "notcodex-claude-resume-")),
      );
      const sessionId = "550e8400-e29b-41d4-a716-446655440000";
      const config = NodePath.join(root, "config");
      const directory = NodePath.join(config, "projects", root.replace(/[^a-zA-Z0-9]/g, "-"));
      const harness = makeHarness({
        environment: {
          CLAUDE_CONFIG_DIR: config,
          CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
          CLAUDE_CODE_RESUME_REASON: "user_resume",
        },
      });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const nativeResume = { nativeThreadId: sessionId };
        const start = {
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          cwd: root,
          resumeCursor: { resume: sessionId },
          nativeResume,
        } as const;
        yield* Effect.flip(adapter.startSession(start));
        assert.isUndefined(harness.getLastCreateQueryInput());
        const user = "550e8400-e29b-41d4-a716-446655440001";
        const abort = "550e8400-e29b-41d4-a716-446655440002";
        const row = (uuid: string, parentUuid: string | null, text: string) =>
          JSON.stringify({
            sessionId,
            cwd: root,
            uuid,
            parentUuid,
            type: "user",
            isSidechain: false,
            timestamp: "2026-12-23T00:00:00.000Z",
            message: { role: "user", content: [{ type: "text", text }] },
          });
        NodeFS.mkdirSync(directory, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(directory, sessionId + ".jsonl"),
          [row(user, null, "original"), row(abort, user, "[Request interrupted by user]"), ""].join(
            "\n",
          ),
        );
        yield* adapter.startSession(start);
        const query = harness.getLastCreateQueryInput();
        assert.equal(query?.options.resume, sessionId);
        assert.equal(query?.options.resumeSessionAt, user);
        assert.isUndefined(query?.options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN);
        assert.isUndefined(query?.options.env?.CLAUDE_CODE_RESUME_REASON);
        const send = { threadId: THREAD_ID, nativeResume };
        yield* Effect.flip(adapter.sendTurn({ ...send, nativeResume: { nativeThreadId: abort } }));
        yield* Effect.flip(adapter.sendTurn({ ...send, input: "original" }));
        yield* adapter.sendTurn(send);
        assert.equal(
          yield* Effect.promise(() => readFirstPromptText(query)),
          "Continue from where you left off.",
        );
        yield* Effect.flip(adapter.startSession(start));
        yield* Effect.flip(adapter.sendTurn(send));
      }).pipe(
        Effect.provide(harness.layer),
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true }))),
      );
    },
  );

  it.effect.each(["session", "thread"] as const)(
    "restores Claude tasks in numeric order from the %s store and applies subagent results after a restart",
    (store) => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "notcodex-claude-restart-"));
      const oldId = "550e8400-e29b-41d4-a716-446655440000";
      const directory = NodePath.join(
        root,
        "config",
        "tasks",
        store === "thread" ? THREAD_ID : oldId,
      );
      NodeFS.mkdirSync(directory, { recursive: true });
      for (const [id, subject] of [
        ["10", "Release"],
        ["2", "Test"],
        ["1", "Private"],
      ] as const) {
        NodeFS.writeFileSync(
          NodePath.join(directory, id + ".json"),
          JSON.stringify({
            id,
            subject,
            status: "pending",
            metadata: { _internal: id === "1" },
            blockedBy: id === "10" ? ["2"] : [],
          }),
        );
      }
      NodeFS.writeFileSync(NodePath.join(directory, "3.json"), "{");
      if (store === "thread") {
        const source = NodePath.join(root, "config", "tasks", oldId);
        NodeFS.mkdirSync(source, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(source, "2.json"),
          JSON.stringify({ id: "2", subject: "Stale", status: "completed" }),
        );
      }
      const harness = makeHarness({ environment: { CLAUDE_CONFIG_DIR: "config" } });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const collected = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          cwd: root,
          resumeCursor: { resume: oldId },
        });
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "check", attachments: [] });
        const send = (frame: Record<string, unknown>) =>
          harness.query.emit({
            session_id: oldId,
            parent_tool_use_id: "agent",
            ...frame,
          } as unknown as SDKMessage);
        const tool = (
          id: string,
          name: string,
          input: Record<string, unknown>,
          content: string,
          extra: Record<string, unknown> = {},
        ) => {
          send({
            type: "assistant",
            uuid: id + "-use",
            message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
          });
          send({
            type: "user",
            uuid: id + "-result",
            message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
            ...extra,
          });
        };
        tool("a", "TaskUpdate", { taskId: "2", status: "in_progress" }, "Updated task #2 status");
        tool("b", "TaskCreate", { subject: "Deploy" }, "Task #11 created successfully: Deploy");
        tool("c", "TaskUpdate", { taskId: "11", status: "completed" }, "No such task");
        tool(
          "cancelled",
          "TaskUpdate",
          { taskId: "11", status: "completed" },
          "Updated task #11 status",
          { tool_result_meta: [{ id: "cancelled", non_execution_kind: "cancelled" }] },
        );
        tool(
          "failed",
          "TaskUpdate",
          { taskId: "11", status: "completed" },
          "Updated task #11 status",
          { tool_use_result: { success: false, taskId: "11" } },
        );
        tool("d", "TaskUpdate", { taskId: "10", status: "deleted" }, "Updated task #10 status");
        tool("e", "TaskList", {}, "List", {
          parent_tool_use_id: null,
          tool_use_result: { tasks: [] },
        });
        send({
          type: "result",
          uuid: "finished",
          subtype: "success",
          parent_tool_use_id: null,
          is_error: false,
          errors: [],
        });
        const events = Array.from(yield* Fiber.join(collected));
        const plans = events.flatMap((event) =>
          event.type === "turn.plan.updated" ? [event.payload.plan] : [],
        );
        const test = { step: "Test", status: "inProgress" } as const;
        const release = { step: "Release (blocked by #2)", status: "pending" } as const;
        const deploy = { step: "Deploy", status: "pending" } as const;
        assert.deepEqual(plans, [[test, release], [test, release, deploy], [test, deploy], []]);
      }).pipe(
        Effect.provide(harness.layer),
        Effect.ensuring(Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true }))),
      );
    },
  );

  it.effect("runs Claude SDK sessions with the configured CLAUDE_CONFIG_DIR", () => {
    const harness = makeHarness({ claudeConfig: { homePath: "~/.claude-work" } });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(
        createInput?.options.env?.CLAUDE_CONFIG_DIR,
        NodePath.join(NodeOS.homedir(), ".claude-work", ".claude"),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps the Claude Opus 4.7 default effort to the SDK-supported max value", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-7",
        },
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "max");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps xhigh effort for Claude Opus 4.7 to the SDK-supported max value", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-7",
          [{ id: "effort", value: "xhigh" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "max");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves xhigh effort for Claude Fable 5", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-fable-5",
          [{ id: "effort", value: "xhigh" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "xhigh");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves xhigh effort for Claude Opus 5", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-5",
          [{ id: "effort", value: "xhigh" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "xhigh");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("applies the Claude Opus 5 default context window when options are absent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const modelSelection = createModelSelection(
        ProviderInstanceId.make("claudeAgent"),
        "claude-opus-5",
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection,
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.model, "claude-opus-5[1m]");
      assert.equal(resolveClaudeContextWindow(modelSelection), "1m");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("falls back to default effort when unsupported max is requested for Sonnet 4.6", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-sonnet-4-6",
          [{ id: "effort", value: "max" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "high");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("ignores adaptive effort for Haiku 4.5", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-haiku-4-5",
          [{ id: "effort", value: "high" }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("forwards Claude thinking toggle into SDK settings for Haiku 4.5", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-haiku-4-5",
          [{ id: "thinking", value: false }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.deepEqual(createInput?.options.settings, {
        alwaysThinkingEnabled: false,
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("ignores Claude thinking toggle for non-Haiku models", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-sonnet-4-6",
          [{ id: "thinking", value: false }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.settings, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("forwards claude fast mode into SDK settings", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
          [{ id: "fastMode", value: true }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.deepEqual(createInput?.options.settings, {
        fastMode: true,
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "reports a Fast mode fallback once per native conversation until speed recovers",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          modelSelection: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            "claude-opus-4-6",
            [{ id: "fastMode", value: true }],
          ),
          runtimeMode: "full-access",
        });
        let frame = 0;
        const emit = (data: Record<string, unknown>) =>
          harness.query.emit({
            type: "system",
            session_id: "fast-session",
            uuid: "fast-" + frame++,
            ...data,
          } as unknown as SDKMessage);
        const run = Effect.fnUntraced(function* (
          speeds: readonly (string | null)[],
          result: Record<string, unknown> = {},
          refused = false,
        ) {
          const turn = yield* adapter.sendTurn({
            threadId: THREAD_ID,
            input: "Review",
            attachments: [],
          });
          emit({ subtype: "init", model: "claude-opus-4-6" });
          if (refused)
            emit({
              subtype: "notification",
              priority: "high",
              text: "No credits",
              key: "fast-mode-overage-rejected",
            });
          for (const speed of speeds)
            emit({
              type: "assistant",
              parent_tool_use_id: null,
              message: {
                role: "assistant",
                usage: { speed },
                content: [{ type: "text", text: "Hi." }],
              },
            });
          emit({
            type: "assistant",
            parent_tool_use_id: "child",
            message: { role: "assistant", usage: { speed: "standard" }, content: [] },
          });
          emit({ type: "result", subtype: "success", is_error: false, errors: [], ...result });
          const events = yield* adapter.streamEvents.pipe(
            Stream.takeUntil((e) => e.type === "turn.completed"),
            Stream.runCollect,
          );
          return Array.from(events).flatMap((e) => {
            if (e.type !== "runtime.warning") return [];
            assert.equal(e.turnId, turn.turnId);
            return [e.payload.message];
          });
        });
        assert.deepEqual(yield* run([null]), []);
        assert.deepEqual(
          yield* run([null], { fast_mode_state: "off", fast_mode_disabled_reason: "pending" }),
          [],
        );
        assert.deepEqual(yield* run(["standard"], { origin: { kind: "task-notification" } }), []);
        assert.deepEqual(yield* run([], { fast_mode_state: "off" }), []);
        assert.deepEqual(yield* run([null], {}, true), ["No credits"]);
        assert.deepEqual(yield* run(["standard"], {}, true), []);
        assert.deepEqual(yield* run(["fast"]), []);
        assert.deepEqual(yield* run([null], { fast_mode_state: "cooldown" }), [
          "Claude reached a rate limit for Fast mode. Claude is answering at standard speed.",
        ]);
        assert.deepEqual(
          yield* run(["fast", null], {
            fast_mode_state: "off",
            fast_mode_disabled_reason: "model_not_allowed",
          }),
          ["This model does not support Fast mode. Claude is answering at standard speed."],
        );
        assert.deepEqual(yield* run(["fast", "standard"]), [
          "Claude did not apply Fast mode. Claude is answering at standard speed.",
        ]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect.each([true, false])(
    "does not report a Fast mode fallback if steering changes the request (%s)",
    (startFast) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const model = (enabled: boolean) =>
          createModelSelection(ProviderInstanceId.make("claudeAgent"), "claude-opus-4-6", [
            { id: "fastMode", value: enabled },
          ]);
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          modelSelection: model(startFast),
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "Review", attachments: [] });
        harness.query.applyFlagSettings = async () => {};
        for (const enabled of startFast ? [false, true] : [true]) {
          yield* adapter.sendTurn({
            threadId,
            input: "Follow up",
            attachments: [],
            modelSelection: model(enabled),
            steer: { expectedTurnId: turn.turnId, clientUserMessageId: "follow-" + enabled },
          });
        }
        harness.query.emit({
          type: "assistant",
          uuid: "reply",
          session_id: "test",
          parent_tool_use_id: null,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Hi" }],
            usage: { speed: "standard" },
          },
        } as unknown as SDKMessage);
        harness.query.emit({
          type: "result",
          subtype: "success",
          uuid: "result",
          session_id: "test",
          fast_mode_state: "off",
          is_error: false,
        } as unknown as SDKMessage);
        const events = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((e) => e.type === "turn.completed"),
          Stream.runCollect,
        );
        assert.isFalse(Array.from(events).some((e) => e.type === "runtime.warning"));
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("ignores claude fast mode for non-opus models", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-sonnet-4-6",
          [{ id: "fastMode", value: true }],
        ),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.settings, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("treats ultrathink as a prompt keyword instead of a session effort", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-sonnet-4-6",
          [{ id: "effort", value: "ultrathink" }],
        ),
        runtimeMode: "full-access",
      });

      assert.isTrue(
        Exit.hasInterrupts(
          yield* Effect.exit(
            adapter.sendTurn({ threadId: session.threadId, input: "cancelled" }, Effect.interrupt),
          ),
        ),
      );
      assert.isTrue((yield* adapter.listSessions()).every((s) => s.activeTurnId === undefined));
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "Investigate the edge cases",
        attachments: [],
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-sonnet-4-6",
          [{ id: "effort", value: "ultrathink" }],
        ),
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.effort, "high");
      const promptText = yield* Effect.promise(() => readFirstPromptText(createInput));
      assert.equal(promptText, "Ultrathink:\nInvestigate the edge cases");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps compact commands intact when ultrathink is selected", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const modelSelection = createModelSelection(
        ProviderInstanceId.make("claudeAgent"),
        "claude-sonnet-4-6",
        [{ id: "effort", value: "ultrathink" }],
      );
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection,
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/compact",
        attachments: [],
        modelSelection,
      });

      const promptText = yield* Effect.promise(() =>
        readFirstPromptText(harness.getLastCreateQueryInput()),
      );
      assert.equal(promptText, "/compact");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("embeds image attachments in Claude user messages", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-attachments-"));
    const harness = makeHarness({
      cwd: "/tmp/project-claude-attachments",
      baseDir,
    });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          NodeFS.rmSync(baseDir, {
            recursive: true,
            force: true,
          }),
        ),
      );

      const adapter = yield* ClaudeAdapter;
      const { attachmentsDir } = yield* ServerConfig;

      const attachment = {
        type: "image" as const,
        id: "thread-claude-attachment-12345678-1234-1234-1234-123456789abc",
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const attachmentPath = NodePath.join(attachmentsDir, attachmentRelativePath(attachment)!);
      NodeFS.mkdirSync(NodePath.dirname(attachmentPath), { recursive: true });
      NodeFS.writeFileSync(attachmentPath, Uint8Array.from([1, 2, 3, 4]));

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "What's in this image?",
        attachments: [attachment],
      });

      const createInput = harness.getLastCreateQueryInput();
      const promptMessage = yield* Effect.promise(() => readFirstPromptMessage(createInput));
      assert.isDefined(promptMessage);
      assert.deepEqual(promptMessage?.message.content, [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        },
        {
          type: "text",
          text: "What's in this image?",
        },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  // The Claude CLI reads a streamed user message as a slash-command invocation
  // only when the final content block is text. Leading with the text block sent
  // every image-carrying turn down the plain-prompt path, so `/skill args`
  // reached the agent unexpanded with no error anywhere.
  it.effect("puts the command text last so attachments do not suppress expansion", () => {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-attachments-"));
    const harness = makeHarness({
      cwd: "/tmp/project-claude-command-attachments",
      baseDir,
    });
    return Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          NodeFS.rmSync(baseDir, {
            recursive: true,
            force: true,
          }),
        ),
      );

      const adapter = yield* ClaudeAdapter;
      const { attachmentsDir } = yield* ServerConfig;

      const imageAttachment = {
        type: "image" as const,
        id: "thread-claude-attachment-22345678-1234-1234-1234-123456789abc",
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const fileAttachment = {
        type: "file" as const,
        id: "thread-claude-attachment-32345678-1234-1234-1234-123456789abc",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4,
      };
      for (const attachment of [imageAttachment, fileAttachment]) {
        const attachmentPath = NodePath.join(attachmentsDir, attachmentRelativePath(attachment)!);
        NodeFS.mkdirSync(NodePath.dirname(attachmentPath), { recursive: true });
        NodeFS.writeFileSync(attachmentPath, Uint8Array.from([1, 2, 3, 4]));
      }

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/flow-patterns hello",
        attachments: [],
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/flow-patterns hello",
        attachments: [imageAttachment],
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "/flow-patterns hello",
        attachments: [fileAttachment],
      });

      const prompts = yield* Effect.promise(() =>
        readPromptMessages(harness.getLastCreateQueryInput(), 3),
      );
      const commandBlock = {
        type: "text" as const,
        text: "/flow-patterns hello",
      };

      assert.deepEqual(prompts[0]?.message.content, [commandBlock]);
      assert.deepEqual(prompts[1]?.message.content, [
        {
          type: "image",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "AQIDBA==",
          },
        },
        commandBlock,
      ]);
      // Non-image attachments never become content blocks. Claude reaches them
      // through the path line ProviderService writes into the prompt, so the
      // text block stays last on its own.
      assert.deepEqual(prompts[2]?.message.content, [commandBlock]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("maps Claude stream/runtime messages to canonical provider runtime events", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 10).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-5",
        },
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "stream-0",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "stream-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "Hi",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "stream-2",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "stream-3",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-1",
            name: "Bash",
            input: {
              command: "ls",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "stream-4",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "933cf065-8298-4de8-85ac-79b11416df20",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-1",
          content: [{ type: "text", text: "Hi" }],
        },
      } as unknown as SDKMessage);

      // A late subagent snapshot must never become the parent conversation's fork point.
      harness.query.emit({
        type: "assistant",
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "2644a450-8b81-4d2c-a584-d5c48e7208e2",
        parent_tool_use_id: "background-agent",
        message: { id: "agent-message", content: [{ type: "text", text: "child" }] },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        uuid: "result-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "item.started",
          "item.completed",
          "turn.completed",
        ],
      );

      const turnStarted = runtimeEvents[3];
      assert.equal(turnStarted?.type, "turn.started");
      if (turnStarted?.type === "turn.started") {
        assert.equal(String(turnStarted.turnId), String(turn.turnId));
      }

      const deltaEvent = runtimeEvents.find((event) => event.type === "content.delta");
      assert.equal(deltaEvent?.type, "content.delta");
      if (deltaEvent?.type === "content.delta") {
        assert.equal(deltaEvent.payload.delta, "Hi");
        assert.equal(String(deltaEvent.turnId), String(turn.turnId));
      }

      const toolStarted = runtimeEvents.find((event) => event.type === "item.started");
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        assert.equal(toolStarted.payload.itemType, "command_execution");
      }

      const assistantCompletedIndex = runtimeEvents.findIndex(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      const toolStartedIndex = runtimeEvents.findIndex((event) => event.type === "item.started");
      assert.equal(
        assistantCompletedIndex >= 0 &&
          toolStartedIndex >= 0 &&
          assistantCompletedIndex < toolStartedIndex,
        true,
      );

      const turnCompleted = runtimeEvents[runtimeEvents.length - 1];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "completed");
        assert.deepEqual(turnCompleted.payload.nativeForkPoint, {
          sessionId: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
          messageId: "933cf065-8298-4de8-85ac-79b11416df20",
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not emit turn.completed for a result with no active turn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // Collect through session.exited so the window after the second result
      // is deterministically inside the collection: both results are queued
      // after sendTurn returns and drain in order on the one stream consumer.
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((event) => event.type === "session.exited"),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        num_turns: 1,
        session_id: "sdk-session-1",
        uuid: "result-real",
      } as unknown as SDKMessage);

      // Second result with no turn in flight — the shape the resume
      // handshake (system/init + result(num_turns: 0)) delivers, and the
      // same completeTurn branch every no-turnState result lands in. This
      // used to emit an untargeted turn.completed; it must emit nothing.
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        num_turns: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
        session_id: "sdk-session-1",
        uuid: "result-handshake",
      } as unknown as SDKMessage);

      harness.query.finish();

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const completions = runtimeEvents.filter((event) => event.type === "turn.completed");
      // Exactly one completion — the real turn's, targeted at its turn id.
      // The buggy branch produced a second, untargeted one here.
      assert.equal(completions.length, 1);
      const completed = completions[0];
      if (completed?.type === "turn.completed") {
        assert.equal(String(completed.turnId), String(turn.turnId));
        assert.equal(completed.payload.state, "completed");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const outcome of [
    "retry",
    "read",
    "stop",
    "failure",
    "later call",
    "backgrounded",
    "task done",
    "resolved",
    "timeout",
    "delayed",
    "wake",
  ] as const) {
    it.effect("backgrounds only the blocking Claude tool on an unread steer - " + outcome, () => {
      const harness = makeHarness();
      const calls: string[] = [];
      harness.query.backgroundTasks = async (id) => {
        calls.push(id);
        if (outcome === "failure") throw new Error("unsupported control request");
        return outcome !== "timeout" && calls.length > 1;
      };
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        const emit = (message: object) =>
          harness.query.emit({
            session_id: "session",
            uuid: "sample",
            parent_tool_use_id: null,
            ...message,
          } as unknown as SDKMessage);
        const stream = (type: string) => emit({ type: "stream_event", event: { type } });
        const tool = (id: string, name: string, input: object = {}) => ({
          type: "tool_use",
          id,
          name,
          input,
        });
        const snapshot = (
          id: string,
          content: object[],
          parent_tool_use_id: string | null = null,
        ) =>
          emit({
            type: "assistant",
            parent_tool_use_id,
            message: {
              id,
              type: "message",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content,
            },
          });
        stream("message_start");
        snapshot("nested", [tool("child", "Bash")], "parent");
        snapshot("detached", [tool("background", "Agent", { run_in_background: true })]);
        snapshot("mcp", [tool("mcp", "mcp__test__Bash")]);
        snapshot("batch", [tool("shell", "Bash", { command: "build" })]);
        yield* TestClock.adjust(1);
        const send = (direct: boolean, id: string) =>
          adapter.sendTurn({
            threadId,
            input: id,
            attachments: [],
            steer: { expectedTurnId: turn.turnId, clientUserMessageId: id, direct },
          });
        yield* send(outcome !== "delayed" && outcome !== "wake", "follow");
        const [, prompt] = yield* Effect.promise(() =>
          readPromptMessages(harness.getLastCreateQueryInput(), 2),
        );
        yield* TestClock.adjust(10);
        assert.deepEqual(calls, []);
        if (outcome === "later call") snapshot("batch", [tool("reader", "Read")]);
        stream("message_stop");
        yield* TestClock.adjust(10);
        if (outcome === "later call") {
          yield* TestClock.adjust("15 seconds");
          assert.deepEqual(calls, []);
          return;
        }
        if (outcome === "delayed" || outcome === "wake") {
          assert.deepEqual(calls, []);
          if (outcome === "wake") yield* send(true, "direct");
          else yield* TestClock.adjust("3 seconds");
          yield* TestClock.adjust(10);
        }
        assert.deepEqual(calls, ["shell"]);
        if (outcome === "stop") yield* adapter.interruptTurn(threadId, turn.turnId);
        if (outcome === "read")
          emit({ type: "command_lifecycle", command_uuid: prompt?.uuid, state: "started" });
        if (outcome === "resolved")
          emit({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: "shell", content: "done" }],
            },
          });
        if (outcome === "task done" || outcome === "backgrounded") {
          emit({
            type: "system",
            subtype: "task_started",
            task_id: "task",
            tool_use_id: "shell",
            description: "build",
          });
          if (outcome === "backgrounded") {
            emit({
              type: "system",
              subtype: "task_updated",
              task_id: "task",
              patch: { is_backgrounded: true },
            });
          } else {
            emit({
              type: "system",
              subtype: "task_notification",
              task_id: "task",
              status: "completed",
              summary: "done",
            });
          }
        }
        if (outcome === "retry") yield* send(true, "again");
        yield* TestClock.adjust(10);
        yield* TestClock.adjust("20 seconds");
        if (outcome === "timeout") {
          assert.isAtLeast(calls.length, 14);
          assert.isAtMost(calls.length, 16);
        } else if (outcome === "retry" || outcome === "delayed" || outcome === "wake") {
          assert.deepEqual(calls, ["shell", "shell"]);
          yield* send(true, "last");
          yield* TestClock.adjust("5 seconds");
          assert.equal(calls.length, 2);
        } else assert.deepEqual(calls, ["shell"]);
      }).pipe(Effect.provide(harness.layer));
    });
  }

  it.effect.each(["aborted_streaming", "aborted_tools"] as const)(
    "keeps a second Claude follow-up after a held reply and %s",
    (terminal_reason) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const events = yield* Stream.takeUntil(
          adapter.streamEvents,
          (e) => e.type === "turn.completed",
        ).pipe(Stream.runCollect, Effect.forkChild);
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        const { turnId } = yield* adapter.sendTurn({
          threadId,
          input: "Run the build",
          attachments: [],
        });
        for (const id of ["first", "second"]) {
          yield* adapter.sendTurn({
            threadId,
            input: id,
            attachments: [],
            steer: { expectedTurnId: turnId, clientUserMessageId: id },
          });
        }
        const [, first, second] = yield* Effect.promise(() =>
          readPromptMessages(harness.getLastCreateQueryInput(), 3),
        );
        assert.ok(first?.uuid);
        assert.ok(second?.uuid);
        assert.notEqual(first.uuid, second.uuid);
        const emit = (message: Record<string, unknown>) =>
          harness.query.emit({ session_id: "session-steer", ...message } as unknown as SDKMessage);
        const result = { type: "result", subtype: "success", errors: [], is_error: false };
        emit({
          ...result,
          uuid: "build-done",
          user_message_uuid: "original",
          stop_reason: "before",
        });
        emit({ type: "command_lifecycle", command_uuid: first.uuid, state: "started" });
        emit({
          ...result,
          uuid: "first-aborted",
          subtype: "error_during_execution",
          terminal_reason,
          is_error: true,
          user_message_uuid: first.uuid,
        });
        emit({ type: "command_lifecycle", command_uuid: second.uuid, state: "started" });
        emit({
          ...result,
          uuid: "second-done",
          user_message_uuid: second.uuid,
          stop_reason: "after",
        });
        const collected = Array.from(yield* Fiber.join(events));
        assert.equal(collected.filter((e) => e.type === "turn.started").length, 1);
        const end = collected.find((e) => e.type === "turn.completed");
        assert.equal(end?.turnId, turnId);
        assert.equal(end?.payload.state, "completed");
        assert.equal(end?.payload.stopReason, "after");
        assert.isUndefined(end?.payload.unreadSteerIds);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  for (const outcome of ["started", "discarded", "echoed", "legacy"] as const) {
    it.effect("tracks targeted Claude delivery when a follow-up is " + outcome, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const events = yield* Stream.takeUntil(
          adapter.streamEvents,
          (e) => e.type === "turn.completed",
        ).pipe(Stream.runCollect, Effect.forkChild);
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        const turn = yield* adapter.sendTurn({ threadId, input: "first", attachments: [] });
        const steer = { expectedTurnId: turn.turnId, clientUserMessageId: "follow" };
        const send = { threadId, input: "/src/file.ts needs tests", attachments: [], steer };
        for (const wrong of [
          { ...steer, expectedTurnId: TurnId.make("stale") },
          { ...steer, nativeThreadId: "replaced" },
        ]) {
          assert.equal(
            (yield* adapter.sendTurn({ ...send, steer: wrong }).pipe(Effect.result))._tag,
            "Failure",
          );
        }
        assert.equal((yield* adapter.sendTurn(send)).turnId, turn.turnId);
        const [, prompt] = yield* Effect.promise(() =>
          readPromptMessages(harness.getLastCreateQueryInput(), 2),
        );
        assert.ok(prompt?.uuid);
        assert.equal(prompt.priority, "next");
        assert.equal(Reflect.get(prompt, "client_composed"), true);
        const result = {
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-steer",
          uuid: "first-result",
          stop_reason: "first",
        };
        harness.query.emit({
          ...result,
          ...(outcome === "legacy" ? {} : { user_message_uuids: ["first"] }),
        } as unknown as SDKMessage);
        if (outcome === "started" || outcome === "discarded")
          harness.query.emit({
            type: "command_lifecycle",
            command_uuid: prompt.uuid,
            state: outcome,
          } as unknown as SDKMessage);
        if (outcome === "started" || outcome === "echoed")
          harness.query.emit({
            ...result,
            uuid: "follow-result",
            user_message_uuid: prompt.uuid,
            stop_reason: "second",
          } as unknown as SDKMessage);
        const collected = Array.from(yield* Fiber.join(events));
        assert.equal(collected.filter((e) => e.type === "turn.started").length, 1);
        const ended = collected.find((e) => e.type === "turn.completed");
        assert.equal(ended?.turnId, turn.turnId);
        assert.equal(
          ended?.payload.stopReason,
          outcome === "discarded" || outcome === "legacy" ? "first" : "second",
        );
        assert.deepEqual(
          ended?.payload.readSteerIds,
          outcome === "started" || outcome === "echoed" ? ["follow"] : undefined,
        );
        assert.deepEqual(
          ended?.payload.unreadSteerIds,
          outcome === "discarded" ? ["follow"] : undefined,
        );
        assert.equal((yield* adapter.sendTurn(send).pipe(Effect.result))._tag, "Failure");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  for (const outcome of [
    "applied",
    "rejected",
    "flags rejected",
    "stopped",
    "completed",
  ] as const) {
    it.effect("keeps the targeted prompt behind its Claude model update - " + outcome, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const initial = { instanceId, model: "claude-sonnet-4-6" };
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          modelSelection: initial,
        });
        const turn = yield* adapter.sendTurn({
          threadId,
          input: "first",
          attachments: [],
          modelSelection: initial,
        });
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const changes: string[] = [];
        const flags: object[] = [];
        harness.query.applyFlagSettings = async (settings) => {
          flags.push(settings);
          if (outcome === "flags rejected" && flags.length === 1)
            throw new Error("settings failed");
        };
        harness.query.setModel = async (id) => {
          changes.push(String(id));
          entered.resolve();
          await release.promise;
          if (outcome === "rejected") throw new Error("unavailable");
        };
        const next = {
          threadId,
          input: "switch",
          attachments: [],
          modelSelection: { instanceId, model: "claude-opus-4-6" },
          steer: { expectedTurnId: turn.turnId, clientUserMessageId: "follow" },
        };
        const sending = yield* adapter.sendTurn(next).pipe(Effect.result, Effect.forkChild);
        yield* Effect.promise(() =>
          Promise.race([
            entered.promise,
            new Promise<void>((resolve) => sending.addObserver(() => resolve())),
          ]),
        );
        assert.deepEqual(changes, ["claude-opus-4-6"]);
        if (outcome === "stopped") yield* adapter.interruptTurn(threadId, turn.turnId);
        if (outcome === "completed") {
          const ended = yield* Stream.takeUntil(
            adapter.streamEvents,
            (e) => e.type === "turn.completed",
          ).pipe(Stream.runCollect, Effect.forkChild);
          harness.query.emit({
            type: "result",
            subtype: "success",
            is_error: false,
            errors: [],
            session_id: "sdk-steer",
            uuid: "first-result",
            stop_reason: "first",
          } as unknown as SDKMessage);
          const event = Array.from(yield* Fiber.join(ended)).find(
            (e) => e.type === "turn.completed",
          );
          assert.deepEqual(event?.payload.unreadSteerIds, ["follow"]);
        }
        release.resolve();
        const result = yield* Fiber.join(sending);
        if (outcome === "applied") {
          assert.equal(result._tag, "Success");
          const [, prompt] = yield* Effect.promise(() =>
            readPromptMessages(harness.getLastCreateQueryInput(), 2),
          );
          assert.equal(prompt?.priority, "next");
          assert.equal(
            (yield* adapter.sendTurn({
              ...next,
              steer: { ...next.steer, clientUserMessageId: "again" },
            })).turnId,
            turn.turnId,
          );
          assert.deepEqual(changes, ["claude-opus-4-6"]);
          assert.deepEqual(flags, [{ effortLevel: "high", fastMode: null, ultracode: null }]);
        } else assert.equal(result._tag, "Failure");
        if (outcome === "completed" && result._tag === "Failure") {
          assert.isTrue(
            result.failure._tag === "ProviderAdapterRequestError" && result.failure.reportedUnread,
          );
        }
        if (outcome === "flags rejected") {
          yield* adapter.sendTurn({ ...next, input: "restore", modelSelection: initial });
          assert.deepEqual(changes, ["claude-opus-4-6", "claude-sonnet-4-6"]);
          assert.lengthOf(flags, 2);
          const [, prompt] = yield* Effect.promise(() =>
            readPromptMessages(harness.getLastCreateQueryInput(), 2),
          );
          assert.deepEqual(prompt?.message.content, [{ type: "text", text: "restore" }]);
        }
      }).pipe(Effect.provide(harness.layer));
    });
  }

  it.effect("steers a running turn instead of opening a new one on mid-turn sendTurn", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.takeUntil(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runCollect, Effect.forkChild);

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "run 5 commands",
        attachments: [],
      });

      // Steer: a second sendTurn while the turn is still running continues
      // the same turn — the message is queued into the live agent loop.
      const steeredTurn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "actually run 15",
        attachments: [],
      });
      assert.equal(String(steeredTurn.turnId), String(turn.turnId));

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-steer",
        uuid: "assistant-steer-1",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-steer-1",
          content: [{ type: "text", text: "Adjusting to 15." }],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-steer",
        uuid: "result-steer-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const turnStartedEvents = runtimeEvents.filter((event) => event.type === "turn.started");
      const turnCompletedEvents = runtimeEvents.filter((event) => event.type === "turn.completed");

      // One turn boundary for the whole run: the steer produced no
      // turn.completed/turn.started pair.
      assert.equal(turnStartedEvents.length, 1);
      assert.equal(String(turnStartedEvents[0]?.turnId), String(turn.turnId));
      assert.equal(turnCompletedEvents.length, 1);
      assert.equal(String(turnCompletedEvents[0]?.turnId), String(turn.turnId));
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "identifies Claude MCP calls before the display name arrives and keeps it through completion",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const events = yield* Stream.takeUntil(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runCollect, Effect.forkChild);
        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "Check weather",
          attachments: [],
        });
        let serial = 0;
        const emit = (message: Record<string, unknown>) =>
          harness.query.emit({
            session_id: "sdk-mcp",
            parent_tool_use_id: null,
            uuid: `mcp-${++serial}`,
            ...message,
          } as unknown as SDKMessage);
        for (const [index, name] of [
          "mcp__claude_ai_weather__get_weather",
          "mcp__linear__create_issue",
          "mcp__agents__shell-command",
        ].entries()) {
          const id = "tool-" + index;
          const block = { type: "tool_use", id, name, input: {} };
          emit({
            type: "stream_event",
            event: { type: "content_block_start", index, content_block: block },
          });
          emit({
            type: "assistant",
            message: { id: "msg-" + index, content: [block] },
            tool_use_meta: [
              { id, display_name: index === 0 ? "Check   weather" : "x".repeat(161) },
            ],
          });
          emit({
            type: "user",
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: id, content: "OK" }],
            },
          });
        }
        emit({ type: "result", subtype: "success", is_error: false, errors: [] });
        const collected = Array.from(yield* Fiber.join(events));
        const items = collected.filter(
          (e) =>
            e.type === "item.started" || e.type === "item.updated" || e.type === "item.completed",
        );
        assert.deepEqual(
          items
            .filter((e) => e.type === "item.started")
            .map((e) => [e.payload.itemType, e.payload.title]),
          [
            ["mcp_tool_call", "get weather"],
            ["mcp_tool_call", "create issue"],
            ["mcp_tool_call", "shell command"],
          ],
        );
        assert.deepEqual(
          items.filter((e) => e.type === "item.completed").map((e) => e.payload.title),
          ["Check weather", "create issue", "shell command"],
        );
        assert.isTrue(
          items.some(
            (e) =>
              e.type === "item.updated" &&
              e.payload.title === "Check weather" &&
              e.raw?.method === "claude/assistant",
          ),
        );
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("maps Claude reasoning deltas, streamed tool inputs, and tool results", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 11).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-thinking",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "thinking_delta",
            thinking: "Let",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-grep-1",
            name: "Grep",
            input: {},
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-input-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 1,
          delta: {
            type: "input_json_delta",
            partial_json: '{"pattern":"foo","path":"src"}',
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-tool-streams",
        uuid: "stream-tool-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-tool-streams",
        uuid: "user-tool-result",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-grep-1",
              content: "src/example.ts:1:foo",
            },
          ],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-tool-streams",
        uuid: "result-tool-streams",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.started",
          "item.updated",
          "item.updated",
          "item.completed",
          "turn.completed",
        ],
      );

      const reasoningDelta = runtimeEvents.find(
        (event) => event.type === "content.delta" && event.payload.streamKind === "reasoning_text",
      );
      assert.equal(reasoningDelta?.type, "content.delta");
      if (reasoningDelta?.type === "content.delta") {
        assert.equal(reasoningDelta.payload.delta, "Let");
        assert.equal(String(reasoningDelta.turnId), String(turn.turnId));
      }

      const toolStarted = runtimeEvents.find((event) => event.type === "item.started");
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        assert.equal(toolStarted.payload.itemType, "dynamic_tool_call");
      }

      const toolInputUpdated = runtimeEvents.find(
        (event) =>
          event.type === "item.updated" &&
          (event.payload.data as { input?: { pattern?: string; path?: string } } | undefined)?.input
            ?.pattern === "foo",
      );
      assert.equal(toolInputUpdated?.type, "item.updated");
      if (toolInputUpdated?.type === "item.updated") {
        assert.deepEqual(toolInputUpdated.payload.data, {
          toolName: "Grep",
          input: {
            pattern: "foo",
            path: "src",
          },
        });
      }

      const toolResultUpdated = runtimeEvents.find(
        (event) =>
          event.type === "item.updated" &&
          (event.payload.data as { result?: { tool_use_id?: string } } | undefined)?.result
            ?.tool_use_id === "tool-grep-1",
      );
      assert.equal(toolResultUpdated?.type, "item.updated");
      if (toolResultUpdated?.type === "item.updated") {
        assert.equal(
          (
            toolResultUpdated.payload.data as {
              result?: { content?: string };
            }
          ).result?.content,
          "src/example.ts:1:foo",
        );
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("falls back to a default plan step label for blank TodoWrite content", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 10).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-todo-plan",
        uuid: "stream-todo-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-todo-1",
            name: "TodoWrite",
            input: {},
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-todo-plan",
        uuid: "stream-todo-input",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 1,
          delta: {
            type: "input_json_delta",
            partial_json:
              '{"todos":[{"content":"   ","status":"in_progress"},{"content":"Ship it","status":"completed"}]}',
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-todo-plan",
        uuid: "stream-todo-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-todo-plan",
        uuid: "result-todo-plan",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const planUpdated = runtimeEvents.find((event) => event.type === "turn.plan.updated");
      assert.equal(planUpdated?.type, "turn.plan.updated");
      if (planUpdated?.type === "turn.plan.updated") {
        assert.equal(String(planUpdated.turnId), String(turn.turnId));
        assert.deepEqual(planUpdated.payload.plan, [
          { step: "Task", status: "inProgress" },
          { step: "Ship it", status: "completed" },
        ]);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("classifies Claude Task tool invocations as collaboration agent work", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "delegate this",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-task",
        uuid: "stream-task-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "tool_use",
            id: "tool-task-1",
            name: "Task",
            input: {
              description: "Review the database layer",
              prompt: "Audit the SQL changes",
              subagent_type: "code-reviewer",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-task",
        uuid: "assistant-task-1",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-task-1",
          content: [{ type: "text", text: "Delegated" }],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-task",
        uuid: "result-task-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const toolStarted = runtimeEvents.find((event) => event.type === "item.started");
      assert.equal(toolStarted?.type, "item.started");
      if (toolStarted?.type === "item.started") {
        assert.equal(toolStarted.payload.itemType, "collab_agent_tool_call");
        assert.equal(toolStarted.payload.title, "Subagent task");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("treats user-aborted Claude results as interrupted without a runtime error", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "error_during_execution",
        is_error: false,
        errors: ["Error: Request was aborted."],
        stop_reason: "tool_use",
        session_id: "sdk-session-abort",
        uuid: "result-abort",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "turn.completed",
        ],
      );

      const turnCompleted = runtimeEvents[runtimeEvents.length - 1];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "interrupted");
        assert.equal(turnCompleted.payload.errorMessage, "Error: Request was aborted.");
        assert.equal(turnCompleted.payload.stopReason, "tool_use");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("treats aborted_tools results as interrupted and hides ede_diagnostic errors", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      // Exact shape the CLI emits when Stop lands mid-tool-call: is_error
      // is true and the only error is internal diagnostic telemetry.
      harness.query.emit({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],
        stop_reason: "tool_use",
        terminal_reason: "aborted_tools",
        session_id: "sdk-session-abort-tools",
        uuid: "result-abort-tools",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "turn.completed",
        ],
      );

      const turnCompleted = runtimeEvents[runtimeEvents.length - 1];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "interrupted");
        assert.equal(turnCompleted.payload.errorMessage, undefined);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const outcome of [
    "stopped",
    "completed",
    "failed",
    "killed",
    "rejected",
    "timeout",
  ] as const) {
    it.effect("native subagent stop confirms only the owning launch " + outcome, () => {
      const harness = makeHarness();
      const calls: string[] = [];
      let seq = 0;
      const emit = (event: Record<string, unknown>) =>
        harness.query.emit({
          type: "system",
          session_id: "550e8400-e29b-41d4-a716-446655440001",
          uuid: "frame-" + seq++,
          ...event,
        } as unknown as SDKMessage);
      harness.query.stopTask = async (id) => {
        calls.push(id);
        if (outcome === "rejected") throw new Error("Not running");
        if (outcome === "timeout") return;
        if (outcome === "killed")
          emit({ subtype: "task_updated", task_id: id, patch: { status: "killed" } });
        else emit({ subtype: "task_notification", task_id: id, status: outcome, summary: "Done" });
      };
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const starts = yield* adapter.streamEvents.pipe(
          Stream.filter((e) => e.type === "task.started"),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkChild,
        );
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId, input: "Review", attachments: [] });
        emit({ subtype: "init", model: "claude-sonnet-4-6" });
        for (const id of ["child", "peer", "shell", "child"])
          emit({
            subtype: "task_started",
            task_id: id,
            task_type: id === "shell" ? "local_bash" : "local_agent",
            description: id,
          });
        const [old, peer, shell, child] = yield* Fiber.join(starts);
        assert.ok(old && peer && shell && child && adapter.stopSubagent);
        assert.equal(child.payload.stopLaunchId, child.eventId);
        assert.isUndefined(shell.payload.stopLaunchId);
        const request = { threadId, taskId: "child", launchId: child.eventId };
        for (const wrong of [
          { launchId: old.eventId },
          { taskId: "peer" },
          { taskId: "shell", launchId: shell.eventId },
          { threadId: RESUME_THREAD_ID },
        ]) {
          assert.equal(yield* adapter.stopSubagent({ ...request, ...wrong }), "unavailable");
        }
        assert.deepEqual(calls, []);
        const stopping = yield* adapter.stopSubagent(request).pipe(Effect.forkChild);
        if (outcome === "timeout") {
          yield* TestClock.adjust("1 second");
          assert.equal(yield* adapter.stopSubagent(request), "pending");
          yield* TestClock.adjust("2 seconds");
        }
        const result = yield* Fiber.join(stopping);
        const expected =
          outcome === "stopped" || outcome === "killed"
            ? "cancelled"
            : outcome === "timeout" || outcome === "rejected"
              ? "unconfirmed"
              : outcome;
        assert.equal(result, expected);
        if (expected !== "unconfirmed")
          assert.equal(yield* adapter.stopSubagent(request), expected);
        assert.deepEqual(calls, ["child"]);
        assert.equal(harness.query.closeCalls, 0);
        assert.ok((yield* adapter.listSessions())[0]?.activeTurnId);
      }).pipe(Effect.provide(harness.layer));
    });
  }

  it.effect(
    "reconciles Claude background commands after init without reviving finished work",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const seen = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((e) => e.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId, input: "Build", attachments: [] });
        const oldId = "550e8400-e29b-41d4-a716-446655440000";
        const session = "550e8400-e29b-41d4-a716-446655440001";
        let n = 0;
        const emit = (event: Record<string, unknown>) =>
          harness.query.emit({
            type: "system",
            uuid: "frame-" + n++,
            session_id: session,
            ...event,
          } as unknown as SDKMessage);
        emit({ subtype: "init", model: "claude-sonnet-4-6", session_id: oldId });
        emit({
          type: "assistant",
          parent_tool_use_id: null,
          session_id: oldId,
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "tool-build",
                name: "Bash",
                input: { command: "vp run build" },
              },
            ],
          },
        });
        const shell = { task_id: "shell", task_type: "local_bash", description: "Build" };
        emit({
          ...shell,
          subtype: "task_started",
          tool_use_id: "tool-build",
          is_backgrounded: false,
          session_id: oldId,
        });
        emit({ subtype: "init", model: "claude-sonnet-4-6" });
        const mcp = { task_id: "fetch", task_type: "mcp_task", description: "Fetch" };
        const agent = { task_id: "agent", task_type: "local_agent", description: "Review" };
        emit({ ...agent, subtype: "task_started" });
        const level = (tasks: unknown) =>
          emit({ subtype: "background_tasks_changed", tasks, session_id: oldId });
        level([shell, shell, mcp, agent]);
        level([shell, mcp, agent]);
        level("bad");
        level([null, {}]);
        level([shell, null]);
        emit({
          type: "assistant",
          parent_tool_use_id: null,
          session_id: oldId,
          message: { role: "assistant", content: [] },
        });
        level([mcp]);
        emit({
          subtype: "task_notification",
          task_id: "shell",
          status: "completed",
          summary: "built",
          session_id: oldId,
        });
        emit({
          subtype: "task_notification",
          task_id: "shell",
          status: "completed",
          summary: "built",
          session_id: oldId,
        });
        level([shell, mcp]);
        level([]);
        emit({
          subtype: "task_notification",
          task_id: "fetch",
          status: "failed",
          summary: "no network",
        });
        emit({
          subtype: "task_notification",
          task_id: "agent",
          status: "completed",
          summary: "reviewed",
        });
        emit({ ...agent, subtype: "task_started", tool_use_id: "resume" });
        emit({
          subtype: "task_notification",
          task_id: "agent",
          status: "completed",
          summary: "reviewed again",
        });
        emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: oldId,
        });
        const events = Array.from(yield* Fiber.join(seen));
        const tasks = events.flatMap((e) =>
          e.type === "task.started" || e.type === "task.updated" || e.type === "task.completed"
            ? [e]
            : [],
        );
        assert.deepEqual(
          tasks.map((e) => [
            e.payload.taskId,
            e.type === "task.started" ? "started" : e.payload.status,
          ]),
          [
            ["agent", "started"],
            ["shell", "started"],
            ["fetch", "started"],
            ["shell", "idle"],
            ["shell", "completed"],
            ["fetch", "idle"],
            ["fetch", "failed"],
            ["agent", "completed"],
            ["agent", "started"],
            ["agent", "completed"],
          ],
        );
        const build = tasks.find((e) => e.payload.taskId === "shell");
        assert.equal(build?.payload.backgroundCommand, "vp run build");
        assert.equal(build?.payload.toolUseId, "tool-build");
        assert.deepEqual(
          events.filter((e) => e.type === "thread.started").map((e) => e.payload.providerThreadId),
          [oldId, session],
        );
        const [active] = yield* adapter.listSessions();
        assert.equal((active?.resumeCursor as { resume?: string } | undefined)?.resume, session);
        assert.notProperty(active?.resumeCursor, "resumeSessionAt");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  for (const scenario of [
    "empty",
    "restart",
    "result only",
    "tokens",
    "model",
    "nested",
  ] as const) {
    it.effect("reuses the last reply only for an empty provider wake: " + scenario, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const sessionId = "971176b2-55bd-4dd2-8d28-c7e7d105ef32";
        const messageId = "971176b2-55bd-4dd2-8d28-c7e7d105ef34";
        const adapter = yield* ClaudeAdapter;
        const woke = yield* Deferred.make<void>();
        const all = yield* adapter.streamEvents.pipe(
          Stream.tap((e) =>
            e.type === "turn.started" && e.payload.backgroundWake
              ? Deferred.succeed(woke, undefined)
              : Effect.void,
          ),
          Stream.takeUntil((e) => e.type === "session.exited"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Build", attachments: [] });
        let n = 0;
        const emit = (data: Record<string, unknown>) =>
          harness.query.emit({
            type: "system",
            session_id: sessionId,
            uuid: "e" + n++,
            ...data,
          } as unknown as SDKMessage);
        const result = { type: "result", subtype: "success", is_error: false, errors: [] };
        emit({ subtype: "init", model: "claude-sonnet-4-6" });
        emit({
          subtype: "background_tasks_changed",
          tasks: [
            { task_id: "build", task_type: "local_bash" },
            { task_id: "nested", task_type: "local_bash", parent_task_id: "sub" },
          ],
        });

        const reply = {
          type: "assistant",
          parent_tool_use_id: null,
          uuid: messageId,
          message: { role: "assistant", content: [{ type: "text", text: "first reply" }] },
        };
        emit(reply);
        emit(result);
        emit({ subtype: "background_tasks_changed", tasks: [] });
        emit({
          subtype: "task_notification",
          task_id: "build",
          status: "completed",
          summary: "done",
        });
        emit({ subtype: "init", parent_tool_use_id: null });
        if (scenario === "nested") emit({ ...reply, parent_tool_use_id: "sub" });
        if (scenario === "restart") {
          yield* Deferred.await(woke);
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "restart", attachments: [] });
        }
        emit({
          ...result,
          result: scenario === "result only" ? "updated" : "",
          modelUsage: scenario === "model" ? { sonnet: {} } : {},
          usage: { input_tokens: 0, output_tokens: scenario === "tokens" ? 5 : 0 },
        });
        harness.query.finish();
        const events = Array.from(yield* Fiber.join(all));
        const ends = events.filter((e) => e.type === "turn.completed");
        assert.deepEqual(ends[0]?.payload.nativeForkPoint, { sessionId, messageId });
        assert.equal(ends[1]?.payload.state, "completed");
        assert.deepEqual(
          ends[1]?.payload.nativeForkPoint,
          scenario === "empty" || scenario === "restart" ? { sessionId, messageId } : undefined,
        );
      }).pipe(Effect.provide(harness.layer));
    });
  }
  for (const opening of ["init", "assistant"] as const) {
    it.effect(
      `starts one provider wake at the first root ${opening} and ignores nested and replayed replies`,
      () => {
        const harness = makeHarness();
        return Effect.gen(function* () {
          const adapter = yield* ClaudeAdapter;
          const all = yield* adapter.streamEvents.pipe(
            Stream.takeUntil((e) => e.type === "session.exited"),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* adapter.startSession({
            threadId: THREAD_ID,
            provider: ProviderDriverKind.make("claudeAgent"),
            runtimeMode: "full-access",
          });
          yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Build", attachments: [] });
          let n = 0;
          const emit = (data: Record<string, unknown>) =>
            harness.query.emit({
              type: "system",
              session_id: "native",
              uuid: "e" + n++,
              ...data,
            } as unknown as SDKMessage);
          const result = { type: "result", subtype: "success", is_error: false, errors: [] };
          emit({ subtype: "init", model: "claude-sonnet-4-6" });
          emit({
            subtype: "background_tasks_changed",
            tasks: [
              { task_id: "build", task_type: "local_bash" },
              { task_id: "nested", task_type: "local_bash", parent_task_id: "sub" },
            ],
          });
          emit(result);
          emit({ subtype: "background_tasks_changed", tasks: [] });
          for (const id of ["build", "nested", "build"])
            emit({
              subtype: "task_notification",
              task_id: id,
              status: "completed",
              summary: "done",
            });
          emit({ subtype: "init", parent_tool_use_id: "sub", session_id: "nested" });
          if (opening === "init") {
            emit({ subtype: "init", parent_tool_use_id: null });
            emit({ ...result, session_id: "old" });
          }
          const reply = {
            type: "assistant",
            uuid: "answer",
            parent_tool_use_id: null,
            message: { role: "assistant", content: [{ type: "text", text: "Built" }] },
          };
          emit({ ...reply, parent_tool_use_id: "sub" });
          emit({
            ...reply,
            session_id: "old",
            uuid: "old-reply",
            message: { role: "assistant", content: [{ type: "text", text: "Stale" }] },
          });
          emit(reply);
          emit(result);
          emit(reply);
          emit(result);
          // A later init without a pending task must not start another run.
          emit({ subtype: "init", parent_tool_use_id: null });
          harness.query.finish();
          const events = Array.from(yield* Fiber.join(all));
          const starts = events.filter((e) => e.type === "turn.started");
          assert.lengthOf(starts, 2);
          assert.deepEqual(starts[1]?.payload.backgroundWake, {
            nativeThreadId: "native",
            taskIds: [RuntimeTaskId.make("build")],
          });
          assert.isUndefined(starts[0]?.payload.backgroundWake);
          const output = events.filter((e) => e.type === "content.delta");
          assert.deepEqual(
            output.map((e) => e.payload.delta),
            ["Built"],
          );
          assert.equal(output[0]?.turnId, starts[1]?.turnId);
          const configs = events.filter(
            (e) => e.type === "session.configured" && e.raw?.messageType === "system:init",
          );
          assert.lengthOf(configs, opening === "init" ? 3 : 2);
          assert.isUndefined(configs.at(-1)?.turnId);
          if (opening === "init") {
            assert.equal(configs[1]?.turnId, starts[1]?.turnId);
            assert.isBelow(events.indexOf(starts[1]!), events.indexOf(configs[1]!));
          }
          assert.deepEqual(
            events.filter((e) => e.type === "turn.completed").map((e) => e.payload.state),
            ["completed", "completed"],
          );
          assert.deepEqual(
            events
              .filter((e) => e.type === "task.completed")
              .filter((e) => e.payload.taskId === "build")
              .map((e) => e.payload.status),
            ["completed"],
          );
          assert.isFalse(yield* adapter.hasSession(THREAD_ID));
        }).pipe(Effect.provide(harness.layer));
      },
    );
  }

  it.effect("interrupts the outgoing Claude query before releasing a worktree tool result", () => {
    const harness = makeHarness();
    const scope = {
      threadId: THREAD_ID,
      environmentId: EnvironmentId.make("local"),
      providerInstanceId: ProviderInstanceId.make("custom-claude"),
      providerSessionId: "move-session",
      capabilities: new Set(["worktree"] as const),
      issuedAt: 1,
    };
    return Effect.gen(function* () {
      const config = {
        ...scope,
        endpoint: "http://localhost/mcp",
        authorizationHeader: "Bearer test",
      };
      McpProviderSession.setMcpProviderSession(config);
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Move to branch", attachments: [] });
      const calls: string[] = [];
      harness.query.interrupt = () => {
        calls.push("interrupt:" + harness.query.closeCalls);
        return Promise.resolve();
      };
      const response = yield* Effect.void.pipe(
        McpProviderSession.awaitWorktreeDetach(scope),
        Effect.tap(() => Effect.sync(() => calls.push("response"))),
        Effect.forkChild({ startImmediately: true }),
      );
      assert.isTrue(McpProviderSession.handingOffWorktree(config));
      yield* adapter.stopSession(THREAD_ID);
      assert.deepEqual(calls, ["interrupt:0"]);
      assert.equal(harness.query.closeCalls, 1);
      McpProviderSession.clearMcpProviderSession(THREAD_ID);
      yield* Fiber.join(response);
      assert.deepEqual(calls, ["interrupt:0", "response"]);
    }).pipe(
      Effect.provide(harness.layer),
      Effect.ensuring(Effect.sync(() => McpProviderSession.clearMcpProviderSession(THREAD_ID))),
    );
  });

  it.effect("binds background waits to live top-level work through native session changes", () => {
    const harness = makeHarness();
    const scope = {
      threadId: THREAD_ID,
      environmentId: EnvironmentId.make("local"),
      providerInstanceId: ProviderInstanceId.make("custom-claude"),
      providerSessionId: "wait-session",
      capabilities: new Set<"preview">(),
      issuedAt: 1,
    };
    return Effect.gen(function* () {
      McpProviderSession.setMcpProviderSession({
        ...scope,
        endpoint: "http://localhost/mcp",
        authorizationHeader: "Bearer test",
      });
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const options = harness.getLastCreateQueryInput()?.options;
      assert.isTrue(options?.allowedTools?.includes("mcp__notcodex__background_wait"));
      const prompt = options?.systemPrompt;
      assert.isTrue(
        typeof prompt === "object" &&
          !Array.isArray(prompt) &&
          prompt.append?.includes("mcp__notcodex__background_wait"),
      );
      const wait = McpProviderSession.backgroundWaitFor(scope);
      assert.isDefined(wait);
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Build", attachments: [] });
      let n = 0;
      const emit = (data: Record<string, unknown>) =>
        harness.query.emit({
          type: "system",
          session_id: "old",
          uuid: "bg-" + n++,
          ...data,
        } as unknown as SDKMessage);
      const shell = { task_id: "shell", task_type: "local_bash", description: "Build" };
      const child = { ...shell, task_id: "nested", parent_task_id: "agent" };
      const level = (tasks: unknown[]) => emit({ subtype: "background_tasks_changed", tasks });
      const until = (predicate: (e: ProviderRuntimeEvent) => boolean) =>
        adapter.streamEvents.pipe(
          Stream.takeUntil(predicate),
          Stream.runCollect,
          Effect.map(Array.from<ProviderRuntimeEvent>),
        );
      emit({ subtype: "init", model: "sonnet" });
      level([shell, child]);
      emit({ subtype: "init", model: "sonnet", session_id: "new" });
      yield* until((e) => e.type === "thread.started" && e.payload.providerThreadId === "new");
      assert.deepEqual(
        yield* wait({ taskIds: ["shell", "shell", "nested", "unknown"], needsUserAction: true }),
        { matched: ["shell"], unmatched: ["nested", "unknown"] },
      );
      yield* wait({ taskIds: ["shell"], needsUserAction: true });
      level([child, shell]);
      yield* wait({ taskIds: ["shell"], waiting: false, needsUserAction: true });
      yield* wait({ taskIds: ["shell"], needsUserAction: true });
      level([]);
      emit({
        subtype: "task_notification",
        task_id: "shell",
        status: "completed",
        summary: "Built",
      });
      const events = yield* until((e) => e.type === "task.completed");
      assert.deepEqual(
        events.flatMap((e) =>
          e.type === "task.updated" && e.payload.taskId === "shell"
            ? [e.payload.backgroundWait]
            : [],
        ),
        ["input", null, "input", "working"],
      );
      assert.isTrue(Exit.isFailure(yield* Effect.exit(wait({ taskIds: ["shell"] }))));
      assert.deepEqual(yield* wait({ taskIds: ["shell"], waiting: false }), {
        matched: [],
        unmatched: ["shell"],
      });
      yield* adapter.stopSession(THREAD_ID);
      assert.isUndefined(McpProviderSession.backgroundWaitFor(scope));
    }).pipe(
      Effect.provide(harness.layer),
      Effect.ensuring(Effect.sync(() => McpProviderSession.clearMcpProviderSession(THREAD_ID))),
    );
  });

  it.effect("keeps Claude background work after a failed turn and stops it on session exit", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const all = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((e) => e.type === "session.exited"),
        Stream.runCollect,
        Effect.forkChild,
      );
      const { threadId } = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId, input: "Build", attachments: [] });
      const emit = (event: Record<string, unknown>) =>
        harness.query.emit({
          type: "system",
          session_id: "session",
          ...event,
        } as unknown as SDKMessage);
      emit({
        subtype: "background_tasks_changed",
        uuid: "bg",
        tasks: [
          { task_id: "watch", task_type: "local_bash", description: "Watch" },
          {
            task_id: "nested",
            task_type: "mcp_task",
            parent_task_id: "worker",
            description: "Nested",
          },
        ],
      });
      emit({
        type: "result",
        uuid: "failed",
        subtype: "error_during_execution",
        is_error: true,
        errors: ["Turn failed"],
      });
      harness.query.finish();
      const events = Array.from(yield* Fiber.join(all));
      const ended = events.filter((e) => e.type === "task.completed");
      assert.deepEqual(
        ended.map((e) => String(e.payload.taskId)),
        ["watch", "nested"],
      );
      assert.equal(ended[1]?.payload.agentId, "worker");
      assert.isTrue(ended.every((e) => e.payload.status === "stopped"));
      assert.isAbove(
        events.findIndex((e) => e.type === "task.completed"),
        events.findIndex((e) => e.type === "turn.completed"),
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("interruptTurn settles live tasks and closes the provider session", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // Wait for the three task.* runtime events to prove the lifecycle
      // handlers processed the emissions (no wall-clock sleeps under the
      // test clock).
      const taskEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type.startsWith("task.")),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "spawn agents",
        attachments: [],
      });

      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-live",
        description: "Agent A",
        task_type: "local_agent",
        uuid: "task-live-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-settled",
        description: "Agent B",
        task_type: "local_agent",
        uuid: "task-settled-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_notification",
        task_id: "task-settled",
        status: "completed",
        output_file: "/tmp/task-settled.jsonl",
        summary: "done",
        uuid: "task-settled-done-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);

      yield* Fiber.join(taskEventsFiber);

      const stoppedTaskEventFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "task.completed"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.interruptTurn(session.threadId, TurnId.make("previous-turn"));
      assert.equal(harness.query.closeCalls, 0);
      yield* adapter.interruptTurn(session.threadId);

      // Closing the session is the hard stop because SDK interrupt can leave
      // resumed background work alive.
      assert.equal(harness.query.closeCalls, 1);

      const sessions = yield* adapter.listSessions();
      assert.equal(sessions.length, 0);

      const stoppedTaskEvents = Array.from(yield* Fiber.join(stoppedTaskEventFiber));
      assert.equal(stoppedTaskEvents.length, 1);
      const stoppedTaskEvent = stoppedTaskEvents[0];
      assert.equal(stoppedTaskEvent?.type, "task.completed");
      if (stoppedTaskEvent?.type === "task.completed") {
        assert.equal(String(stoppedTaskEvent.payload.taskId), "task-live");
        assert.equal(stoppedTaskEvent.payload.status, "stopped");
        assert.equal(stoppedTaskEvent.payload.taskType, "local_agent");
        assert.equal(stoppedTaskEvent.payload.title, "Agent A");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps the session available when process close fails", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      harness.query.closeError = new Error("close failed");

      const result = yield* adapter.interruptTurn(session.threadId).pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.equal(result.failure._tag, "ProviderAdapterProcessError");
      }
      assert.equal(harness.query.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(session.threadId), true);
      assert.equal((yield* adapter.listSessions())[0]?.status, "ready");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("stopAll attempts every session when one process close fails", () => {
    const queries: FakeClaudeQuery[] = [];
    const layer = Layer.effect(
      ClaudeAdapter,
      Effect.gen(function* () {
        const claudeConfig = decodeClaudeSettings({});
        return yield* makeClaudeAdapter(claudeConfig, {
          createQuery: () => {
            const query = new FakeClaudeQuery();
            queries.push(query);
            return query;
          },
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const firstQuery = queries[0];
      if (!firstQuery) {
        return;
      }
      firstQuery.closeError = new Error("close failed");

      const result = yield* adapter.stopAll().pipe(Effect.result);

      assert.equal(result._tag, "Failure");
      assert.equal(queries[0]?.closeCalls, 1);
      assert.equal(queries[1]?.closeCalls, 1);
      assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      assert.equal(yield* adapter.hasSession(RESUME_THREAD_ID), false);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("reuses the live Claude query after a short pause between completed turns", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const query = harness.getLastCreateQueryInput();
      assert.ok(query);
      for (const input of ["first", "second"]) {
        if (input === "second") yield* TestClock.adjust("7 minutes");
        assert.isTrue(yield* adapter.hasSession(THREAD_ID));
        const events = yield* Stream.takeUntil(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runCollect, Effect.forkChild);
        const { turnId } = yield* adapter.sendTurn({ threadId: THREAD_ID, input, attachments: [] });
        harness.query.emit({
          type: "result",
          uuid: input,
          session_id: "sdk-session-pause",
          subtype: "success",
          is_error: false,
          errors: [],
          result: "done",
        } as unknown as SDKMessage);
        const completed = Array.from(yield* Fiber.join(events)).find(
          (event) => event.type === "turn.completed",
        );
        assert.equal(completed?.turnId, turnId);
        assert.equal(completed?.payload.state, "completed");
        assert.equal(harness.getLastCreateQueryInput(), query);
        assert.equal(harness.query.closeCalls, 0);
      }
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("completes with result usage without querying current context usage", () => {
    const harness = makeHarness();
    let getContextUsageCalls = 0;
    Object.assign(harness.query, {
      getContextUsage: async () => {
        getContextUsageCalls += 1;
        return {
          totalTokens: 999,
          maxTokens: 200000,
          isAutoCompactEnabled: true,
        };
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((e) => e.type === "turn.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-result-usage",
        uuid: "assistant-result-usage-1",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-result-usage-1",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 80,
            output_tokens: 20,
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-result-usage",
        uuid: "assistant-result-usage-2",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-result-usage-2",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 180,
            output_tokens: 20,
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-result-usage",
        uuid: "assistant-result-usage-3",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-result-usage-3",
          role: "assistant",
          content: [],
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 1,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-result-usage",
        usage: {
          input_tokens: 400,
          output_tokens: 50,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.equal(getContextUsageCalls, 0);
      const reports = runtimeEvents.filter((event) => event.type === "thread.token-usage.updated");
      assert.deepEqual(
        reports.map((e) => e.payload.usage.usedTokens),
        [100, 200, 200],
      );
      const usageEvent = reports.at(-1);
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload.usage, {
          usedTokens: 200,
          lastUsedTokens: 200,
          totalProcessedTokens: 450,
          inputTokens: 180,
          outputTokens: 20,
          maxTokens: 200000,
        });
      }
      assert.equal(
        runtimeEvents.find((event) => event.type === "turn.completed")?.type,
        "turn.completed",
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves compacted usage when completion follows an older assistant frame", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.takeUntil((e) => e.type === "turn.completed"),
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-compacted-usage",
        uuid: "assistant-compacted-usage",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-compacted-usage",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 180,
            output_tokens: 20,
          },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: {
          pre_tokens: 200,
          post_tokens: 40,
        },
        session_id: "sdk-session-compacted-usage",
        uuid: "compact-boundary-usage",
      } as unknown as SDKMessage);
      // The SDK may replay the old assistant after the compact boundary.
      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-compacted-usage",
        uuid: "late-snapshot",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-compacted-usage",
          role: "assistant",
          content: [],
          usage: { input_tokens: 180, output_tokens: 20 },
        },
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 2,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-compacted-usage",
        usage: {
          input_tokens: 400,
          output_tokens: 50,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents
          .filter((e) => e.type === "thread.token-usage.updated")
          .map((e) => e.payload.usage.usedTokens),
        [200, 40, 40],
      );
      const finalUsageEvent = runtimeEvents.findLast(
        (event) => event.type === "thread.token-usage.updated",
      );
      assert.equal(finalUsageEvent?.type, "thread.token-usage.updated");
      if (finalUsageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(finalUsageEvent.payload.usage, {
          usedTokens: 40,
          lastUsedTokens: 200,
          totalProcessedTokens: 450,
          maxTokens: 200000,
        });
      }
      assert.equal(
        runtimeEvents.find((event) => event.type === "turn.completed")?.type,
        "turn.completed",
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("workflow member coalescing: identical snapshots suppress, changes emit", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // Collect task.progress until member-0's tick-3 emission lands, then
      // evaluate member emissions.
      const progressFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type === "task.progress"),
        Stream.takeUntil(
          // Sentinel: member-0's tick-3 emission (tokens 20) — members are
          // emitted after the coordinator row within a tick.
          (event) =>
            (event.payload as { taskId?: string }).taskId === "wf-coalesce:wf:0" &&
            (event.payload as { typedUsage?: { totalTokens?: number } }).typedUsage?.totalTokens ===
              20,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "run workflow",
        attachments: [],
      });

      const memberSnapshot = (tokens: number) => [
        { type: "workflow_phase", index: 0, title: "Work" },
        {
          type: "workflow_agent",
          index: 0,
          state: "running",
          label: "member-0",
          phaseIndex: 0,
          tokens,
        },
        {
          type: "workflow_agent",
          index: 1,
          state: "running",
          label: "member-1",
          phaseIndex: 0,
          tokens: 50,
        },
      ];
      const tick = (usageTotal: number, snapshot: ReturnType<typeof memberSnapshot>) =>
        harness.query.emit({
          type: "system",
          subtype: "task_progress",
          task_id: "wf-coalesce",
          description: "Coalescing workflow",
          usage: { total_tokens: usageTotal, tool_uses: 1, duration_ms: 10 },
          workflow_progress: snapshot,
          uuid: `wf-tick-${usageTotal}`,
          session_id: "sdk-session",
        } as unknown as SDKMessage);

      // Tick 1: both members are new -> 2 member events.
      tick(100, memberSnapshot(10));
      // Tick 2: IDENTICAL member snapshot -> 0 member events (coordinator
      // usage changed, but members did not).
      tick(200, memberSnapshot(10));
      // Tick 3: member-0's tokens advanced -> exactly 1 member event.
      tick(300, memberSnapshot(20));

      const progressEvents = Array.from(yield* Fiber.join(progressFiber));
      const byMember = new Map<string, number>();
      for (const event of progressEvents) {
        const taskId = (event.payload as { taskId: string }).taskId;
        if (!taskId.includes(":wf:")) continue;
        byMember.set(taskId, (byMember.get(taskId) ?? 0) + 1);
      }
      // member-0: tick 1 + tick 3. member-1: tick 1 only (tick 2 identical,
      // tick 3 unchanged).
      assert.equal(byMember.get("wf-coalesce:wf:0"), 2);
      assert.equal(byMember.get("wf-coalesce:wf:1"), 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps a Claude remote launch running until its native completion", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Review", attachments: [] });
      let n = 0;
      const emit = (data: Record<string, unknown>) =>
        harness.query.emit({
          type: "system",
          session_id: "remote-session",
          uuid: "remote-" + n++,
          ...data,
        } as unknown as SDKMessage);
      emit({
        type: "stream_event",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "launch", name: "Agent", input: {} },
        },
      });
      emit({
        type: "stream_event",
        parent_tool_use_id: null,
        event: { type: "content_block_stop", index: 0 },
      });
      emit({
        subtype: "task_started",
        task_id: "remote",
        tool_use_id: "launch",
        task_type: "remote_agent",
        description: "Review",
      });
      emit({
        type: "user",
        parent_tool_use_id: null,
        tool_use_result: { status: "remote_launched", agentId: "remote" },
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "launch", content: "Started" }],
        },
      });
      emit({ type: "result", subtype: "success", is_error: false, errors: [] });
      emit({
        subtype: "task_notification",
        task_id: "remote",
        tool_use_id: "launch",
        status: "completed",
        summary: "Review completed",
      });
      const events = Array.from(
        yield* adapter.streamEvents.pipe(
          Stream.takeUntil((e) => e.type === "task.completed"),
          Stream.runCollect,
        ),
      );
      assert.deepEqual(
        events
          .filter((e) => e.type.startsWith("task.") || e.type === "turn.completed")
          .map((e) => e.type),
        ["task.started", "turn.completed", "task.completed"],
      );
      assert.isTrue(
        events.some((event) => event.type === "item.completed" && event.itemId === "launch"),
      );
      const done = events.at(-1);
      if (done?.type !== "task.completed") return assert.fail("Expected task completion");
      assert.equal(done.payload.summary, "Review completed");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("task.started carries model/effort; subagent snapshots refine the model", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const taskEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type.startsWith("task.")),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
          [{ id: "effort", value: "max" }],
        ),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "spawn an agent",
        attachments: [],
      });

      // No explicit model/effort on the launch input: the task inherits the
      // session's selection.
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-model",
        description: "Agent M",
        task_type: "local_agent",
        tool_use_id: "toolu_agent_m",
        uuid: "task-model-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      // The subagent's assistant snapshot carries the authoritative API
      // model id, which refines the linkage on later rows.
      harness.query.emit({
        type: "assistant",
        parent_tool_use_id: "toolu_agent_m",
        message: {
          model: "claude-sonnet-5[1m]",
          content: [],
        },
        uuid: "subagent-snapshot-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-model",
        description: "Agent M",
        usage: { total_tokens: 100, tool_uses: 1, duration_ms: 10 },
        uuid: "task-model-progress-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);

      const taskEvents = Array.from(yield* Fiber.join(taskEventsFiber));
      const started = taskEvents[0];
      assert.equal(started?.type, "task.started");
      if (started?.type === "task.started") {
        assert.equal(started.payload.model, "claude-opus-4-6");
        assert.equal(started.payload.effort, "max");
      }
      const progress = taskEvents[1];
      assert.equal(progress?.type, "task.progress");
      if (progress?.type === "task.progress") {
        assert.equal(progress.payload.model, "claude-sonnet-5[1m]");
        assert.equal(progress.payload.effort, "max");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("a subagent snapshot that beats task_started still wins over the seed", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const taskEventsFiber = yield* adapter.streamEvents.pipe(
        Stream.filter((event) => event.type.startsWith("task.")),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
          [{ id: "effort", value: "max" }],
        ),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "spawn an agent",
        attachments: [],
      });

      // The subagent streams its first assistant snapshot before the task is
      // registered, so there is no agent to refine yet.
      harness.query.emit({
        type: "assistant",
        parent_tool_use_id: "toolu_agent_early",
        message: {
          model: "claude-sonnet-5[1m]",
          content: [],
        },
        uuid: "early-snapshot-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_started",
        task_id: "task-early",
        description: "Agent E",
        task_type: "local_agent",
        tool_use_id: "toolu_agent_early",
        uuid: "task-early-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);
      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-early",
        description: "Agent E",
        usage: { total_tokens: 100, tool_uses: 1, duration_ms: 10 },
        uuid: "task-early-progress-uuid",
        session_id: "sdk-session",
      } as unknown as SDKMessage);

      const taskEvents = Array.from(yield* Fiber.join(taskEventsFiber));
      const started = taskEvents[0];
      assert.equal(started?.type, "task.started");
      if (started?.type === "task.started") {
        assert.equal(started.payload.model, "claude-sonnet-5[1m]");
        assert.equal(started.payload.effort, "max");
      }
      const progress = taskEvents[1];
      assert.equal(progress?.type, "task.progress");
      if (progress?.type === "task.progress") {
        assert.equal(progress.payload.model, "claude-sonnet-5[1m]");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("closes the session when the Claude stream aborts after a turn starts", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];

      const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => {
          runtimeEvents.push(event);
        }),
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.fail(new Error("All fibers interrupted without error"));

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      runtimeEventsFiber.interruptUnsafe();
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "turn.completed",
          "session.exited",
        ],
      );

      const turnCompleted = runtimeEvents[4];
      assert.equal(turnCompleted?.type, "turn.completed");
      if (turnCompleted?.type === "turn.completed") {
        assert.equal(String(turnCompleted.turnId), String(turn.turnId));
        assert.equal(turnCompleted.payload.state, "interrupted");
        assert.equal(turnCompleted.payload.errorMessage, "Claude runtime interrupted.");
      }

      const sessionExited = runtimeEvents[5];
      assert.equal(sessionExited?.type, "session.exited");

      assert.equal(yield* adapter.hasSession(THREAD_ID), false);
      const sessions = yield* adapter.listSessions();
      assert.equal(sessions.length, 0);
      assert.equal(harness.query.closeCalls, 1);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("keeps Claude stream failure events structural", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];
      const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => {
          runtimeEvents.push(event);
        }),
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.fail(new Error("credential material that must stay in the cause chain"));

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      runtimeEventsFiber.interruptUnsafe();

      const runtimeError = runtimeEvents.find((event) => event.type === "runtime.error");
      assert.equal(runtimeError?.type, "runtime.error");
      if (runtimeError?.type === "runtime.error") {
        assert.equal(runtimeError.payload.message, "Claude runtime stream failed.");
        assert.deepEqual(runtimeError.payload.detail, {
          failureCount: 1,
          failureTags: ["ProviderAdapterProcessError"],
        });
      }

      const completed = runtimeEvents.find((event) => event.type === "turn.completed");
      assert.equal(completed?.type, "turn.completed");
      if (completed?.type === "turn.completed") {
        assert.equal(completed.payload.state, "failed");
        assert.equal(completed.payload.errorMessage, "Claude runtime stream failed.");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("closes the previous session before replacing an existing thread session", () => {
    const queries: FakeClaudeQuery[] = [];
    const layer = Layer.effect(
      ClaudeAdapter,
      Effect.gen(function* () {
        const claudeConfig = decodeClaudeSettings({});
        return yield* makeClaudeAdapter(claudeConfig, {
          createQuery: () => {
            const query = new FakeClaudeQuery();
            queries.push(query);
            return query;
          },
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const firstSession = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const secondSession = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
        resumeCursor: firstSession.resumeCursor,
      });

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const activeSessions = yield* adapter.listSessions();

      assert.equal(queries.length, 2);
      assert.equal(queries[0]?.closeCalls, 1);
      assert.equal(queries[1]?.closeCalls, 0);
      assert.equal(yield* adapter.hasSession(THREAD_ID), true);
      assert.equal(activeSessions.length, 1);
      assert.deepEqual(activeSessions[0]?.resumeCursor, secondSession.resumeCursor);
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "session.started",
          "session.configured",
          "session.state.changed",
        ],
      );
      assert.equal(
        runtimeEvents.some((event) => event.type === "session.exited"),
        false,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("stopSession does not throw into the SDK prompt consumer", () => {
    // The SDK consumes user messages via `for await (... of prompt)`.
    // Stopping a session must end that loop cleanly — not throw an error.
    //
    // FakeClaudeQuery.close() masks this by resolving pending iterators
    // before the shutdown propagates. Override it to match real SDK behavior
    // where close() does not resolve the prompt consumer.
    const query = new FakeClaudeQuery();
    (query as { close: () => void }).close = () => {
      query.closeCalls += 1;
    };

    let promptConsumerError: unknown = undefined;

    const layer = Layer.effect(
      ClaudeAdapter,
      Effect.gen(function* () {
        const claudeConfig = decodeClaudeSettings({});
        return yield* makeClaudeAdapter(claudeConfig, {
          createQuery: (input) => {
            // Simulate the SDK consuming the prompt iterable
            (async () => {
              try {
                for await (const _message of input.prompt) {
                  /* SDK processes user messages */
                }
              } catch (error) {
                promptConsumerError = error;
              }
            })();
            return query;
          },
        });
      }),
    ).pipe(
      Layer.provideMerge(ServerConfig.layerTest("/tmp/claude-adapter-test", "/tmp")),
      Layer.provideMerge(ServerSettingsService.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.runForEach(
        adapter.streamEvents,
        () => Effect.void,
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.stopSession(THREAD_ID);

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;

      runtimeEventsFiber.interruptUnsafe();

      assert.equal(
        promptConsumerError,
        undefined,
        `Prompt consumer should not receive a thrown error on session stop, ` +
          `but got: "${promptConsumerError instanceof Error ? promptConsumerError.message : String(promptConsumerError)}"`,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(layer),
    );
  });

  it.effect("forwards Claude task progress summaries for subagent updates", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-subagent-1",
        description: "Running background teammate",
        summary: "Code reviewer checked the migration edge cases.",
        usage: {
          total_tokens: 123,
          tool_uses: 4,
          duration_ms: 987,
        },
        session_id: "sdk-session-task-summary",
        uuid: "task-progress-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const progressEvent = runtimeEvents.find((event) => event.type === "task.progress");
      assert.equal(progressEvent?.type, "task.progress");
      if (progressEvent?.type === "task.progress") {
        assert.equal(
          progressEvent.payload.summary,
          "Code reviewer checked the migration edge cases.",
        );
        assert.equal(progressEvent.payload.description, "Running background teammate");
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("consumes undeclared and UX-internal system subtypes without warning rows", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const runtimeEvents: Array<ProviderRuntimeEvent> = [];
      const runtimeEventsFiber = yield* Stream.runForEach(adapter.streamEvents, (event) =>
        Effect.sync(() => runtimeEvents.push(event)),
      ).pipe(Effect.forkChild);

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      // Undeclared wire-only roster snapshot + every typed UX-internal
      // subtype and top-level type consumed silently: none may surface as
      // unknown-subtype warnings.
      for (const message of [
        {
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [{ task_id: "t1", task_type: "local_agent", description: "Say hi" }],
          session_id: "session",
          uuid: "roster",
        },
        {
          type: "system",
          subtype: "vcs_state_changed",
          kind: "push",
          cwd: "/tmp/worktree",
          session_id: "session",
          uuid: "vcs",
        },
        {
          type: "system",
          subtype: "code_change_published",
          provider: "github",
          url: "https://github.com/pingdotgg/t3code/pull/1",
          repo: "pingdotgg/t3code",
          identifier: "1",
          session_id: "session",
          uuid: "ccp",
        },
        {
          type: "system",
          subtype: "task_updated",
          task_id: "t1",
          patch: { status: "running" },
          session_id: "session",
          uuid: "tu",
        },
        { type: "system", subtype: "commands_changed", session_id: "session", uuid: "cc" },
        { type: "system", subtype: "model_refusal_fallback", session_id: "session", uuid: "mrf" },
        { type: "system", subtype: "local_command_output", session_id: "session", uuid: "lco" },
        { type: "system", subtype: "plugin_install", session_id: "session", uuid: "pi" },
        { type: "system", subtype: "memory_recall", session_id: "session", uuid: "mr" },
        { type: "system", subtype: "elicitation_complete", session_id: "session", uuid: "ec" },
        { type: "prompt_suggestion", suggestion: "try this", session_id: "session", uuid: "ps" },
        {
          type: "system",
          subtype: "notification",
          key: "context",
          text: "low priority note",
          priority: "low",
          session_id: "session",
          uuid: "notif",
        },
      ]) {
        harness.query.emit(message as unknown as SDKMessage);
      }
      // High-priority notifications DO surface as a warning row.
      harness.query.emit({
        type: "system",
        subtype: "notification",
        key: "limit",
        text: "context window nearly full",
        priority: "high",
        session_id: "session",
        uuid: "notif-high",
      } as unknown as SDKMessage);
      // session_state_changed maps to the matching session states.
      for (const [state, uuid] of [
        ["running", "ssc-run"],
        ["requires_action", "ssc-req"],
        ["idle", "ssc-idle"],
      ]) {
        harness.query.emit({
          type: "system",
          subtype: "session_state_changed",
          state,
          session_id: "session",
          uuid,
        } as unknown as SDKMessage);
      }
      // api_retry maps to a session heartbeat, not a warning row.
      harness.query.emit({
        type: "system",
        subtype: "api_retry",
        attempt: 3,
        max_retries: 10,
        retry_delay_ms: 1000,
        error_status: 502,
        error: { type: "api_error" },
        session_id: "session",
        uuid: "retry",
      } as unknown as SDKMessage);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      const warnings = runtimeEvents.filter((event) => event.type === "runtime.warning");
      // Exactly one warning: the high-priority notification. Nothing else.
      assert.deepEqual(
        warnings.map((event) => event.payload.message),
        ["context window nearly full"],
      );
      const sessionStates = runtimeEvents
        .filter((event) => event.type === "session.state.changed")
        .map((event) =>
          event.type === "session.state.changed"
            ? `${event.payload.state}:${event.payload.reason ?? ""}`
            : "",
        )
        .filter(
          (entry) => entry.startsWith("running:session_state") || entry.includes("session_state"),
        );
      assert.deepEqual(sessionStates, [
        "running:session_state:running",
        "waiting:session_state:requires_action",
        "ready:session_state:idle",
      ]);
      const heartbeat = runtimeEvents.find(
        (event) =>
          event.type === "session.state.changed" &&
          typeof event.payload.reason === "string" &&
          event.payload.reason.startsWith("api_retry:"),
      );
      assert.equal(heartbeat?.type, "session.state.changed");
      runtimeEventsFiber.interruptUnsafe();
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("consumes Claude command lifecycle notifications silently", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const sessionId = "6e81554e-5cff-4b37-8a39-f3a9051ac234";

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const readyMessage = "command lifecycle test ready";
      const readyFiber = yield* Stream.takeUntil(
        adapter.streamEvents,
        (event) => event.type === "runtime.warning" && event.payload.message === readyMessage,
      ).pipe(Stream.runDrain, Effect.forkChild);
      harness.query.emit({
        type: "system",
        subtype: "notification",
        key: "command-lifecycle-ready",
        text: readyMessage,
        priority: "high",
        session_id: sessionId,
        uuid: "command-lifecycle-ready",
      } as unknown as SDKMessage);
      yield* Fiber.join(readyFiber);

      const processedMessage = "command lifecycle messages processed";
      const runtimeEventsFiber = yield* Stream.takeUntil(
        adapter.streamEvents,
        (event) => event.type === "runtime.warning" && event.payload.message === processedMessage,
      ).pipe(Stream.runCollect, Effect.forkChild);
      for (const [state, uuid] of [
        ["started", "command-started"],
        ["completed", "command-completed"],
      ]) {
        harness.query.emit({
          type: "command_lifecycle",
          command_uuid: "4cd8e8a3-df7a-425d-b6c9-4053abc0b8fd",
          state,
          session_id: sessionId,
          uuid,
        } as unknown as SDKMessage);
      }
      harness.query.emit({
        type: "system",
        subtype: "notification",
        key: "command-lifecycle-processed",
        text: processedMessage,
        priority: "high",
        session_id: sessionId,
        uuid: "command-lifecycle-processed",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        ["runtime.warning"],
      );
      const warning = runtimeEvents[0];
      assert.equal(warning?.type, "runtime.warning");
      if (warning?.type === "runtime.warning") {
        assert.equal(warning.payload.message, processedMessage);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("emits thread token usage updates from Claude task progress", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 6).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "task_progress",
        task_id: "task-usage-1",
        description: "Thinking through the patch",
        usage: {
          total_tokens: 321,
          tool_uses: 2,
          duration_ms: 654,
        },
        session_id: "sdk-session-task-usage",
        uuid: "task-usage-progress-1",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      const progressEvent = runtimeEvents.find((event) => event.type === "task.progress");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            usedTokens: 321,
            lastUsedTokens: 321,
            toolUses: 2,
            durationMs: 654,
          },
        });
      }
      assert.equal(progressEvent?.type, "task.progress");
      if (usageEvent && progressEvent) {
        assert.notStrictEqual(usageEvent.eventId, progressEvent.eventId);
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const [label, variable, disabled, configured, threshold] of [
    ["abbreviated", " 400K ", false, "", 367000],
    ["configured", "400k", false, "300000", 267000],
    ["disabled", "400k", true, "300000", undefined],
    ["at capacity", "1M", false, "", undefined],
    ["invalid", "20k", false, "", undefined],
  ] as const) {
    it.effect("uses the main Claude pass and the " + label + " compaction window", () => {
      const environment = {
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: variable,
        ...(disabled ? { DISABLE_AUTO_COMPACT: "yes" } : {}),
      };
      const harness = makeHarness({ environment, claudeConfig: { autoCompactWindow: configured } });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const events = yield* adapter.streamEvents.pipe(
          Stream.take(7),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "hello", attachments: [] });
        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          duration_ms: 50,
          duration_api_ms: 40,
          num_turns: 1,
          result: "done",
          stop_reason: "end_turn",
          session_id: "context-advisor",
          usage: {
            input_tokens: 400000,
            output_tokens: 500,
            iterations: [
              { type: "message", input_tokens: 150000, output_tokens: 40 },
              {
                type: "message",
                input_tokens: 2000,
                cache_creation_input_tokens: 1200,
                cache_read_input_tokens: 200000,
                output_tokens: 300,
              },
              { type: "advisor_message", input_tokens: 7000, output_tokens: 800 },
            ],
          },
          modelUsage: { "claude-opus-4-6": { contextWindow: 1000000, maxOutputTokens: 64000 } },
        } as unknown as SDKMessage);
        harness.query.finish();
        const event = Array.from(yield* Fiber.join(events)).find(
          (e) => e.type === "thread.token-usage.updated",
        );
        assert.equal(event?.type, "thread.token-usage.updated");
        if (event?.type !== "thread.token-usage.updated") return;
        const usage = event.payload.usage;
        assert.equal(usage.usedTokens, 203500);
        assert.equal(usage.cachedInputTokens, 200000);
        assert.equal(usage.totalProcessedTokens, 400500);
        assert.equal(usage.autoCompactThreshold, threshold);
        assert.equal(usage.compactsAutomatically, threshold === undefined ? undefined : true);
        assert.equal(
          harness.getLastCreateQueryInput()?.options.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW,
          configured || variable,
        );
        assert.equal(environment.CLAUDE_CODE_AUTO_COMPACT_WINDOW, variable);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  for (const [mode, lifetime] of [
    ["short", 300000],
    ["long", 3600000],
    ["unknown", undefined],
    ["late", 300000],
    ["snapshot", 300000],
    ["reset", undefined],
  ] as const) {
    it.effect("tracks Claude stream usage and cache timing (" + mode + ")", () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const events = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "continue", attachments: [] });
        const session_id = "session-cache";
        const frame = (event: unknown, parent_tool_use_id: string | null = null) =>
          harness.query.emit({
            type: "stream_event",
            session_id,
            uuid: "stream",
            parent_tool_use_id,
            event,
          } as unknown as SDKMessage);
        const snapshot = (id: string, usage: unknown) =>
          harness.query.emit({
            type: "assistant",
            session_id,
            uuid: "snapshot-" + id,
            parent_tool_use_id: null,
            message: { id, model: "claude-sonnet-4-6", role: "assistant", content: [], usage },
          } as unknown as SDKMessage);
        const counts = {
          input_tokens: 100,
          cache_creation_input_tokens: 300,
          cache_read_input_tokens: 101000,
          output_tokens: 1,
          cache_creation: {
            ephemeral_1h_input_tokens: mode === "long" ? 300 : 0,
            ephemeral_5m_input_tokens: mode === "unknown" ? 0 : 300,
          },
        };
        const delayed = mode === "late" || mode === "snapshot";
        frame({ type: "message_start", message: { id: "main", usage: delayed ? null : counts } });
        frame({ type: "message_delta", usage: null });
        frame({ type: "message_delta", usage: {} });
        frame({ type: "message_delta", usage: { input_tokens: 650000 } }, "child");
        frame({
          type: "message_delta",
          usage:
            mode === "late"
              ? { ...counts, output_tokens: 19 }
              : { output_tokens: 19, input_tokens: null },
        });
        if (mode === "snapshot") snapshot("main", counts);
        frame({ type: "message_delta", usage: { output_tokens: 31 } });
        snapshot("main", { input_tokens: 1, output_tokens: 1 });
        if (mode === "reset") {
          frame({ type: "message_start", message: { id: "next", usage: {} } });
          frame({ type: "message_delta", usage: { output_tokens: 2 } });
          frame({ type: "message_delta", usage: { input_tokens: 111000, output_tokens: 80 } });
        }
        harness.query.emit({
          type: "result",
          subtype: "success",
          session_id,
          num_turns: 1,
          result: "done",
          is_error: false,
          duration_ms: 1234,
          duration_api_ms: 1000,
          stop_reason: "end_turn",
          usage: { input_tokens: 417000, output_tokens: 3000 },
          modelUsage: { "claude-sonnet-4-6": { contextWindow: 1000000, maxOutputTokens: 64000 } },
        } as unknown as SDKMessage);
        harness.query.finish();
        const reports = Array.from(yield* Fiber.join(events)).filter(
          (e) => e.type === "thread.token-usage.updated",
        );
        const last = reports.at(-1)?.payload.usage;
        assert.equal(last?.usedTokens, mode === "reset" ? 111080 : 101431);
        assert.equal(last?.totalProcessedTokens, 420000);
        assert.equal(last?.promptCacheTtlMs, lifetime);
        const live = reports.slice(0, -1);
        assert.isTrue(live.some((e) => e.payload.usage.usedTokens === 101419));
        assert.isTrue(
          live.every(
            (e) => e.payload.usage.usedTokens >= 101400 && e.payload.usage.usedTokens <= 111080,
          ),
        );
        if (lifetime) {
          const expiry = Date.parse(last?.promptCacheExpiresAt ?? "");
          assert.isTrue(Number.isFinite(expiry));
          const measuredLifetime = expiry - Date.parse(live[0]!.createdAt);
          assert.isAtMost(measuredLifetime, lifetime);
          assert.isAbove(measuredLifetime, lifetime - 10000);
          assert.isTrue(
            live.every((e) => e.payload.usage.promptCacheExpiresAt === last?.promptCacheExpiresAt),
          );
        } else assert.isUndefined(last?.promptCacheExpiresAt);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    });
  }

  it.effect("emits Claude context window on result completion usage snapshots", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 1,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-result-usage",
        usage: {
          input_tokens: 4,
          cache_creation_input_tokens: 2715,
          cache_read_input_tokens: 21144,
          output_tokens: 679,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);
      harness.query.finish();

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            usedTokens: 24542,
            lastUsedTokens: 24542,
            inputTokens: 23863,
            cachedInputTokens: 21144,
            outputTokens: 679,
            maxTokens: 200000,
          },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("clamps oversized Claude usage to the reported context window", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1234,
        duration_api_ms: 1200,
        num_turns: 1,
        result: "done",
        stop_reason: "end_turn",
        session_id: "sdk-session-result-usage-clamped",
        usage: {
          total_tokens: 535000,
        },
        modelUsage: {
          "claude-opus-4-6": {
            contextWindow: 200000,
            maxOutputTokens: 64000,
          },
        },
      } as unknown as SDKMessage);
      harness.query.finish();

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const usageEvent = runtimeEvents.find((event) => event.type === "thread.token-usage.updated");
      assert.equal(usageEvent?.type, "thread.token-usage.updated");
      if (usageEvent?.type === "thread.token-usage.updated") {
        assert.deepEqual(usageEvent.payload, {
          usage: {
            usedTokens: 200000,
            lastUsedTokens: 200000,
            totalProcessedTokens: 535000,
            maxTokens: 200000,
          },
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "preserves oversized Claude result totals after task progress snapshots are recorded",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 9).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );

        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });

        yield* adapter.sendTurn({
          threadId: THREAD_ID,
          input: "hello",
          attachments: [],
        });

        harness.query.emit({
          type: "system",
          subtype: "task_progress",
          task_id: "task-usage-clamped",
          description: "Thinking through the patch",
          usage: {
            total_tokens: 190000,
          },
          session_id: "sdk-session-task-usage-clamped",
          uuid: "task-usage-progress-clamped",
        } as unknown as SDKMessage);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          duration_ms: 1234,
          duration_api_ms: 1200,
          num_turns: 1,
          result: "done",
          stop_reason: "end_turn",
          session_id: "sdk-session-result-usage-clamped-after-progress",
          usage: {
            total_tokens: 535000,
          },
          modelUsage: {
            "claude-opus-4-6": {
              contextWindow: 200000,
              maxOutputTokens: 64000,
            },
          },
        } as unknown as SDKMessage);
        harness.query.finish();

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        const usageEvents = runtimeEvents.filter(
          (event) => event.type === "thread.token-usage.updated",
        );
        const finalUsageEvent = usageEvents.at(-1);
        assert.equal(finalUsageEvent?.type, "thread.token-usage.updated");
        if (finalUsageEvent?.type === "thread.token-usage.updated") {
          assert.deepEqual(finalUsageEvent.payload, {
            usage: {
              usedTokens: 190000,
              lastUsedTokens: 190000,
              totalProcessedTokens: 535000,
              maxTokens: 200000,
            },
          });
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect(
    "emits completion only after turn result when assistant frames arrive before deltas",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
          Stream.runCollect,
          Effect.forkChild,
        );

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });

        const turn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello",
          attachments: [],
        });

        harness.query.emit({
          type: "assistant",
          session_id: "sdk-session-early-assistant",
          uuid: "assistant-early",
          parent_tool_use_id: null,
          message: {
            id: "assistant-message-early",
            content: [
              { type: "tool_use", id: "tool-early", name: "Read", input: { path: "a.ts" } },
            ],
          },
        } as unknown as SDKMessage);

        harness.query.emit({
          type: "stream_event",
          session_id: "sdk-session-early-assistant",
          uuid: "stream-early",
          parent_tool_use_id: null,
          event: {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: "Late text",
            },
          },
        } as unknown as SDKMessage);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-early-assistant",
          uuid: "result-early",
        } as unknown as SDKMessage);

        const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
        assert.deepEqual(
          runtimeEvents.map((event) => event.type),
          [
            "session.started",
            "session.configured",
            "session.state.changed",
            "turn.started",
            "thread.started",
            "content.delta",
            "item.completed",
            "turn.completed",
          ],
        );

        const deltaIndex = runtimeEvents.findIndex((event) => event.type === "content.delta");
        const completedIndex = runtimeEvents.findIndex((event) => event.type === "item.completed");
        assert.equal(deltaIndex >= 0 && completedIndex >= 0 && deltaIndex < completedIndex, true);

        const deltaEvent = runtimeEvents[deltaIndex];
        assert.equal(deltaEvent?.type, "content.delta");
        if (deltaEvent?.type === "content.delta") {
          assert.equal(deltaEvent.payload.delta, "Late text");
          assert.equal(String(deltaEvent.turnId), String(turn.turnId));
        }
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect.each(["retry", "snapshot", "confirmed", "whitespace", "interrupted"] as const)(
    "withdraws only superseded Claude drafts (%s)",
    (mode) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });
        yield* adapter.sendTurn({ threadId: THREAD_ID, input: "Check", attachments: [] });
        let n = 0;
        const emit = (data: Record<string, unknown>) =>
          harness.query.emit({
            uuid: "event-" + n++,
            session_id: "retry",
            parent_tool_use_id: null,
            ...data,
          } as unknown as SDKMessage);
        const stream = (event: Record<string, unknown>) => emit({ type: "stream_event", event });
        const snapshot = (id: string, text: string) =>
          emit({
            type: "assistant",
            message: { id, role: "assistant", content: [{ type: "text", text }] },
          });
        const write = (id: string, text: string, confirmed: boolean) => {
          stream({ type: "message_start", message: { id } });
          stream({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          });
          stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
          if (confirmed) snapshot(id, text);
          stream({ type: "content_block_stop", index: 0 });
          stream({ type: "message_stop" });
        };
        write("first", "First", mode === "confirmed");
        if (mode === "snapshot") {
          stream({ type: "message_start", message: { id: "empty" } });
          stream({ type: "message_stop" });
          snapshot("last", "Replacement");
        } else if (mode !== "interrupted")
          write("next", mode === "whitespace" ? " " : "Replacement", true);
        emit({ type: "result", subtype: "success", is_error: false, errors: [] });
        const events = Array.from(
          yield* adapter.streamEvents.pipe(
            Stream.takeUntil((e) => e.type === "turn.completed"),
            Stream.runCollect,
          ),
        );
        const chunks = events.filter((e) => e.type === "content.delta");
        assert.deepEqual(
          chunks.flatMap((e) => e.payload.supersededAssistantItemIds ?? []),
          mode === "retry" || mode === "snapshot" ? [chunks[0]?.itemId] : [],
        );
        if (mode === "retry" || mode === "snapshot")
          assert.equal(chunks.at(-1)?.payload.delta, "Replacement");
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("creates a fresh assistant message when Claude reuses a text block index", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 9).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-start-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-delta-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "First",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-stop-1",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-start-2",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-delta-2",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "Second",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-reused-text-index",
        uuid: "stream-reused-stop-2",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-reused-text-index",
        uuid: "result-reused-text-index",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "content.delta",
          "item.completed",
        ],
      );

      const assistantDeltas = runtimeEvents.filter(
        (event) => event.type === "content.delta" && event.payload.streamKind === "assistant_text",
      );
      assert.equal(assistantDeltas.length, 2);
      if (assistantDeltas.length !== 2) {
        return;
      }
      const [firstAssistantDelta, secondAssistantDelta] = assistantDeltas;
      assert.equal(firstAssistantDelta?.type, "content.delta");
      assert.equal(secondAssistantDelta?.type, "content.delta");
      if (
        firstAssistantDelta?.type !== "content.delta" ||
        secondAssistantDelta?.type !== "content.delta"
      ) {
        return;
      }
      assert.equal(firstAssistantDelta.payload.delta, "First");
      assert.equal(secondAssistantDelta.payload.delta, "Second");
      assert.notEqual(firstAssistantDelta.itemId, secondAssistantDelta.itemId);

      const assistantCompletions = runtimeEvents.filter(
        (event) =>
          event.type === "item.completed" && event.payload.itemType === "assistant_message",
      );
      assert.equal(assistantCompletions.length, 2);
      assert.equal(String(assistantCompletions[0]?.itemId), String(firstAssistantDelta.itemId));
      assert.equal(String(assistantCompletions[1]?.itemId), String(secondAssistantDelta.itemId));
      assert.notEqual(
        String(assistantCompletions[0]?.itemId),
        String(assistantCompletions[1]?.itemId),
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("falls back to assistant payload text when stream deltas are absent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 8).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-fallback-text",
        uuid: "assistant-fallback",
        parent_tool_use_id: null,
        message: {
          id: "assistant-message-fallback",
          content: [{ type: "text", text: "Fallback hello" }],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-fallback-text",
        uuid: "result-fallback",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "turn.completed",
        ],
      );

      const deltaEvent = runtimeEvents.find((event) => event.type === "content.delta");
      assert.equal(deltaEvent?.type, "content.delta");
      if (deltaEvent?.type === "content.delta") {
        assert.equal(deltaEvent.payload.delta, "Fallback hello");
        assert.equal(String(deltaEvent.turnId), String(turn.turnId));
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("segments Claude assistant text blocks around tool calls", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 13).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-1-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 0,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-1-delta",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "First message.",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-1-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 0,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-tool-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "tool-interleaved-1",
            name: "Grep",
            input: {
              pattern: "assistant",
              path: "src",
            },
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-tool-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 1,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "user",
        session_id: "sdk-session-interleaved",
        uuid: "user-tool-result-interleaved",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-interleaved-1",
              content: "src/example.ts:1:assistant",
            },
          ],
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-2-start",
        parent_tool_use_id: null,
        event: {
          type: "content_block_start",
          index: 2,
          content_block: {
            type: "text",
            text: "",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-2-delta",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 2,
          delta: {
            type: "text_delta",
            text: "Second message.",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-interleaved",
        uuid: "stream-text-2-stop",
        parent_tool_use_id: null,
        event: {
          type: "content_block_stop",
          index: 2,
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-interleaved",
        uuid: "result-interleaved",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
          "content.delta",
          "item.completed",
          "item.started",
          "item.updated",
          "item.completed",
          "content.delta",
          "item.completed",
          "turn.completed",
        ],
      );

      const assistantTextDeltas = runtimeEvents.filter(
        (event) => event.type === "content.delta" && event.payload.streamKind === "assistant_text",
      );
      assert.equal(assistantTextDeltas.length, 2);
      if (assistantTextDeltas.length !== 2) {
        return;
      }
      const [firstAssistantDelta, secondAssistantDelta] = assistantTextDeltas;
      if (!firstAssistantDelta || !secondAssistantDelta) {
        return;
      }
      assert.notEqual(String(firstAssistantDelta.itemId), String(secondAssistantDelta.itemId));

      const firstAssistantCompletedIndex = runtimeEvents.findIndex(
        (event) =>
          event.type === "item.completed" &&
          event.payload.itemType === "assistant_message" &&
          String(event.itemId) === String(firstAssistantDelta.itemId),
      );
      const toolStartedIndex = runtimeEvents.findIndex((event) => event.type === "item.started");
      const secondAssistantDeltaIndex = runtimeEvents.findIndex(
        (event) =>
          event.type === "content.delta" &&
          event.payload.streamKind === "assistant_text" &&
          String(event.itemId) === String(secondAssistantDelta.itemId),
      );

      assert.equal(
        firstAssistantCompletedIndex >= 0 &&
          toolStartedIndex >= 0 &&
          secondAssistantDeltaIndex >= 0 &&
          firstAssistantCompletedIndex < toolStartedIndex &&
          toolStartedIndex < secondAssistantDeltaIndex,
        true,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("does not fabricate provider thread ids before first SDK session_id", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 5).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      assert.equal(session.threadId, THREAD_ID);

      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });
      assert.equal(turn.threadId, THREAD_ID);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-thread-real",
        uuid: "stream-thread-real",
        parent_tool_use_id: null,
        event: {
          type: "message_start",
          message: {
            id: "msg-thread-real",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-thread-real",
        uuid: "result-thread-real",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        [
          "session.started",
          "session.configured",
          "session.state.changed",
          "turn.started",
          "thread.started",
        ],
      );

      const sessionStarted = runtimeEvents[0];
      assert.equal(sessionStarted?.type, "session.started");
      if (sessionStarted?.type === "session.started") {
        assert.equal(sessionStarted.threadId, THREAD_ID);
      }

      const threadStarted = runtimeEvents[4];
      assert.equal(threadStarted?.type, "thread.started");
      if (threadStarted?.type === "thread.started") {
        assert.equal(threadStarted.threadId, THREAD_ID);
        assert.deepEqual(threadStarted.payload, {
          providerThreadId: "sdk-thread-real",
        });
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each([
    "foreground",
    "nested",
    "during launch",
    "moved back",
    "resumed",
    "after reply",
    "later turn",
    "stop",
    "task ended",
  ] as const)("keeps background agent approval ownership stable (%s)", (when) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });
      const idle = adapter.hasProviderWork?.pipe(Effect.map((busy) => !busy));
      assert.isDefined(idle);
      assert.equal(yield* idle, true);
      const turn = yield* adapter.sendTurn({
        threadId: THREAD_ID,
        input: "Review",
        attachments: [],
      });
      const permission = harness.getLastCreateQueryInput()?.options.canUseTool;
      if (!permission) return assert.fail("Missing permission hook");
      const next = (type: ProviderRuntimeEvent["type"]) =>
        adapter.streamEvents.pipe(
          Stream.filter((e) => e.type === type),
          Stream.runHead,
          Effect.map((event) => {
            if (event._tag === "None") throw new Error("Missing " + type);
            return event.value;
          }),
        );
      let n = 0;
      const emit = (data: Record<string, unknown>) =>
        harness.query.emit({
          type: "system",
          session_id: "session-agent",
          uuid: "event-" + n++,
          ...data,
        } as unknown as SDKMessage);
      emit({
        subtype: "task_started",
        task_id: "review",
        task_type: "local_agent",
        description: "Check changes",
        ...(when === "resumed" ? { run_id: "run-1" } : {}),
        is_backgrounded:
          when === "during launch" ||
          when === "resumed" ||
          when === "moved back" ||
          when === "stop" ||
          when === "task ended",
        ...(when === "nested" ? { parent_task_id: "root" } : {}),
      });
      yield* next("task.started");
      if (when === "resumed") {
        const old = permission(
          "Bash",
          { command: "pwd" },
          { agentID: "review", toolUseID: "previous", signal: new AbortController().signal },
        );
        yield* next("request.opened");
        emit({
          subtype: "task_progress",
          task_id: "review",
          run_id: "run-2",
          description: "Resuming",
        });
        emit({
          subtype: "task_started",
          task_id: "review",
          task_type: "local_agent",
          run_id: "run-2",
          is_backgrounded: true,
          description: "Check changes",
        });
        yield* next("task.started");
        assert.equal(((yield* Effect.promise(() => old)) as PermissionResult).behavior, "deny");
      }
      if (when === "moved back") {
        emit({ subtype: "task_updated", task_id: "review", patch: { is_backgrounded: false } });
        yield* next("task.updated");
      }
      if (when === "after reply" || when === "later turn") {
        emit({ type: "result", subtype: "success", is_error: false, errors: [] });
        yield* next("turn.completed");
        assert.equal(yield* idle, false);
      }
      const later = () =>
        adapter.sendTurn({ threadId: THREAD_ID, input: "Another turn", attachments: [] });
      if (when === "later turn") yield* later();
      const controller = new AbortController();
      const answer = permission(
        "Bash",
        { command: "pwd" },
        { agentID: "review", toolUseID: "tool", signal: controller.signal },
      );
      const opened = yield* next("request.opened");
      if (opened.type !== "request.opened" || !opened.requestId)
        return assert.fail("Missing approval");
      const foreground = when === "foreground" || when === "moved back";
      assert.equal(yield* idle, false);
      assert.equal(opened.threadId, THREAD_ID);
      assert.equal(opened.turnId, foreground ? turn.turnId : undefined);
      assert.deepEqual(
        opened.payload.backgroundAgent,
        foreground ? undefined : { taskId: RuntimeTaskId.make("review"), title: "Check changes" },
      );
      if (when === "resumed") {
        const stale = { task_id: "review", run_id: "run-1" };
        emit({ ...stale, subtype: "task_notification", status: "completed", summary: "Old reply" });
        emit({ ...stale, subtype: "task_updated", patch: { status: "killed" } });
        emit({ ...stale, subtype: "task_progress", description: "Old progress" });
        emit({
          ...stale,
          subtype: "task_started",
          task_type: "local_agent",
          description: "Old launch",
        });
        emit({
          subtype: "task_progress",
          task_id: "review",
          run_id: "run-2",
          description: "Current progress",
        });
        const progress = yield* Stream.runHead(adapter.streamEvents);
        if (progress._tag !== "Some" || progress.value.type !== "task.progress")
          return assert.fail("A stale frame reached the resumed agent");
        assert.equal(progress.value.payload.description, "Current progress");
      }
      if (when === "after reply") yield* later();
      if (when === "stop") yield* adapter.stopSession(THREAD_ID);
      else if (when === "task ended")
        emit({
          subtype: "task_notification",
          task_id: "review",
          status: "stopped",
          summary: "Stopped",
        });
      else if (when === "later turn") controller.abort();
      else
        yield* adapter.respondToRequest(
          THREAD_ID,
          ApprovalRequestId.make(opened.requestId),
          "accept",
        );
      const closed = yield* next("request.resolved");
      if (closed.type !== "request.resolved") return assert.fail("Missing resolution");
      assert.equal(closed.threadId, THREAD_ID);
      assert.equal(closed.turnId, opened.turnId);
      assert.equal(closed.requestId, opened.requestId);
      assert.deepEqual(closed.payload.backgroundAgent, opened.payload.backgroundAgent);
      const cancel = when === "stop" || when === "later turn" || when === "task ended";
      assert.equal(closed.payload.decision, cancel ? "cancel" : "accept");
      const result = yield* Effect.promise(() => answer);
      assert.equal((result as PermissionResult).behavior, cancel ? "deny" : "allow");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("bridges approval request/response lifecycle through canUseTool", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "approve this",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-approval-1",
        uuid: "stream-approval-thread",
        parent_tool_use_id: null,
        event: {
          type: "message_start",
          message: {
            id: "msg-approval-thread",
          },
        },
      } as unknown as SDKMessage);

      const threadStarted = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag !== "Some" || threadStarted.value.type !== "thread.started") {
        return;
      }

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "Bash",
        { command: "pwd" },
        {
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "setMode",
              mode: "default",
              destination: "session",
            },
          ],
          toolUseID: "tool-use-1",
        },
      );

      const requested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requested._tag, "Some");
      if (requested._tag !== "Some") {
        return;
      }
      assert.equal(requested.value.type, "request.opened");
      if (requested.value.type !== "request.opened") {
        return;
      }
      assert.deepEqual(requested.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-use-1"),
      });
      const runtimeRequestId = requested.value.requestId;
      assert.equal(typeof runtimeRequestId, "string");
      if (runtimeRequestId === undefined) {
        return;
      }

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.make(runtimeRequestId),
        "accept",
      );

      const resolved = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolved._tag, "Some");
      if (resolved._tag !== "Some") {
        return;
      }
      assert.equal(resolved.value.type, "request.resolved");
      if (resolved.value.type !== "request.resolved") {
        return;
      }
      assert.equal(resolved.value.requestId, requested.value.requestId);
      assert.equal(resolved.value.payload.decision, "accept");
      assert.deepEqual(resolved.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-use-1"),
      });

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("acceptForSession returns session-scoped permission updates", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "approve this for the session",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const respondToNextRequest = Effect.gen(function* () {
        const requested = yield* Stream.runHead(adapter.streamEvents);
        assert.equal(requested._tag, "Some");
        if (requested._tag !== "Some" || requested.value.type !== "request.opened") {
          return;
        }
        const runtimeRequestId = requested.value.requestId;
        assert.equal(typeof runtimeRequestId, "string");
        if (runtimeRequestId === undefined) {
          return;
        }
        yield* adapter.respondToRequest(
          session.threadId,
          ApprovalRequestId.make(runtimeRequestId),
          "acceptForSession",
        );
        yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);
      });

      // MCP tools frequently arrive with no usable suggestion (Claude Code
      // sends an empty array); the decision must still stick for the session.
      const mcpPermissionPromise = canUseTool(
        "mcp__linear__create_issue",
        { title: "hello" },
        {
          signal: new AbortController().signal,
          suggestions: [],
          toolUseID: "tool-use-mcp-1",
        },
      );
      yield* respondToNextRequest;
      const mcpPermission = (yield* Effect.promise(() => mcpPermissionPromise)) as PermissionResult;
      assert.equal(mcpPermission.behavior, "allow");
      if (mcpPermission.behavior !== "allow") {
        return;
      }
      assert.deepEqual(mcpPermission.updatedPermissions, [
        {
          type: "addRules",
          rules: [{ toolName: "mcp__linear__create_issue" }],
          behavior: "allow",
          destination: "session",
        },
      ]);

      // Received suggestions are reused but rescoped to the session —
      // echoing "localSettings" would persist a session-only choice to disk.
      const bashPermissionPromise = canUseTool(
        "Bash",
        { command: "git status" },
        {
          signal: new AbortController().signal,
          suggestions: [
            {
              type: "addRules",
              rules: [{ toolName: "Bash", ruleContent: "git status" }],
              behavior: "allow",
              destination: "localSettings",
            },
          ],
          toolUseID: "tool-use-bash-1",
        },
      );
      yield* respondToNextRequest;
      const bashPermission = (yield* Effect.promise(
        () => bashPermissionPromise,
      )) as PermissionResult;
      assert.equal(bashPermission.behavior, "allow");
      if (bashPermission.behavior !== "allow") {
        return;
      }
      assert.deepEqual(bashPermission.updatedPermissions, [
        {
          type: "addRules",
          rules: [{ toolName: "Bash", ruleContent: "git status" }],
          behavior: "allow",
          destination: "session",
        },
      ]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("classifies Agent tools and read-only Claude tools correctly for approvals", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const agentPermissionPromise = canUseTool(
        "Agent",
        {},
        {
          signal: new AbortController().signal,
          toolUseID: "tool-agent-1",
        },
      );

      const agentRequested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(agentRequested._tag, "Some");
      if (agentRequested._tag !== "Some" || agentRequested.value.type !== "request.opened") {
        return;
      }
      assert.equal(agentRequested.value.payload.requestType, "dynamic_tool_call");

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.make(String(agentRequested.value.requestId)),
        "accept",
      );
      yield* Stream.runHead(adapter.streamEvents);
      yield* Effect.promise(() => agentPermissionPromise);

      const grepPermissionPromise = canUseTool(
        "Grep",
        { pattern: "foo", path: "src" },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-grep-approval-1",
        },
      );

      const grepRequested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(grepRequested._tag, "Some");
      if (grepRequested._tag !== "Some" || grepRequested.value.type !== "request.opened") {
        return;
      }
      assert.equal(grepRequested.value.payload.requestType, "file_read_approval");

      yield* adapter.respondToRequest(
        session.threadId,
        ApprovalRequestId.make(String(grepRequested.value.requestId)),
        "accept",
      );
      yield* Stream.runHead(adapter.streamEvents);
      yield* Effect.promise(() => grepPermissionPromise);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  for (const failure of [
    "result",
    "stderr",
    "foreign",
    "generic",
    "fresh",
    "answered",
    "adopted",
  ] as const) {
    it.effect("identifies only a missing Claude resume before output - " + failure, () => {
      const harness = makeHarness({
        environment: {
          CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
          CLAUDE_CODE_RESUME_REASON: "user_resume",
          KEEP: "yes",
        },
      });
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const all = yield* adapter.streamEvents.pipe(
          Stream.takeUntil((e) => e.type === "session.exited"),
          Stream.runCollect,
          Effect.forkChild,
        );
        const resume = "550e8400-e29b-41d4-a716-446655440000";
        const other = "550e8400-e29b-41d4-a716-446655440001";
        const threadId = THREAD_ID;
        yield* adapter.startSession({
          threadId,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          ...(failure === "fresh" ? {} : { resumeCursor: { resume } }),
        });
        const options = harness.getLastCreateQueryInput()?.options;
        yield* adapter.sendTurn({ threadId, input: "Continue", attachments: [] });
        const missing =
          "No conversation found with session ID: " + (failure === "foreign" ? other : resume);
        const emit = (extra: Record<string, unknown>) =>
          harness.query.emit({
            session_id: resume,
            uuid: "test",
            ...extra,
          } as unknown as SDKMessage);
        if (failure === "answered")
          emit({
            type: "assistant",
            message: { role: "assistant", content: [{ type: "text", text: "Kept" }] },
          });
        if (failure === "adopted") emit({ type: "system", subtype: "init", session_id: other });
        if (failure === "stderr") {
          options?.stderr?.("private unrelated error\n" + missing.slice(0, 25));
          options?.stderr?.(missing.slice(25) + ".\n");
          harness.query.fail(new Error("Claude exited with code 1"));
        } else {
          emit({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            errors: [failure === "generic" ? "Authentication failed" : missing],
          });
          harness.query.finish();
        }
        const events = Array.from(yield* Fiber.join(all));
        const error = events.find((e) => e.type === "runtime.error");
        assert.equal(
          error?.payload.missingClaudeSessionId,
          failure === "result" || failure === "stderr" ? resume : undefined,
        );
        if (failure === "result" || failure === "stderr") {
          assert.include(error?.payload.message ?? "", "Send the message again");
          assert.notInclude(error?.payload.message ?? "", resume);
          assert.notInclude(error?.payload.message ?? "", "private");
        }
        assert.equal(options?.env?.KEEP, "yes");
        assert.isUndefined(options?.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN);
        assert.isUndefined(options?.env?.CLAUDE_CODE_RESUME_REASON);
      }).pipe(Effect.provide(harness.layer));
    });
  }

  it.effect("passes Claude resume ids without pinning a stale assistant checkpoint", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        resumeCursor: {
          threadId: "resume-thread-1",
          resume: "550e8400-e29b-41d4-a716-446655440000",
          resumeSessionAt: "assistant-99",
          turnCount: 3,
        },
        runtimeMode: "full-access",
      });

      assert.equal(session.threadId, RESUME_THREAD_ID);
      assert.deepEqual(session.resumeCursor, {
        threadId: RESUME_THREAD_ID,
        resume: "550e8400-e29b-41d4-a716-446655440000",
        resumeSessionAt: "assistant-99",
        turnCount: 3,
      });

      const createInput = harness.getLastCreateQueryInput();
      assert.equal(createInput?.options.resume, "550e8400-e29b-41d4-a716-446655440000");
      assert.equal(createInput?.options.sessionId, undefined);
      assert.equal(createInput?.options.resumeSessionAt, undefined);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("preserves durable resume ids across Claude resume hooks", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const durableSessionId = "550e8400-e29b-41d4-a716-446655440000";
      const transientHookSessionId = "7368d0c7-40a3-4d8a-bcc1-ac80c49f2719";

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 7).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        resumeCursor: {
          threadId: RESUME_THREAD_ID,
          resume: durableSessionId,
          resumeSessionAt: "assistant-99",
          turnCount: 3,
        },
        runtimeMode: "full-access",
      });

      harness.query.emit({
        type: "system",
        subtype: "hook_started",
        hook_id: "resume-hook-1",
        hook_name: "SessionStart:resume",
        hook_event: "SessionStart",
        session_id: transientHookSessionId,
        uuid: "resume-hook-started",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "hook_response",
        hook_id: "resume-hook-1",
        hook_name: "SessionStart:resume",
        hook_event: "SessionStart",
        output: "",
        stdout: "",
        stderr: "",
        outcome: "success",
        session_id: transientHookSessionId,
        uuid: "resume-hook-response",
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "system",
        subtype: "init",
        apiKeySource: "none",
        claude_code_version: "test",
        cwd: "/tmp/claude-adapter-test",
        tools: [],
        mcp_servers: [],
        model: "claude-sonnet-4-5",
        permissionMode: "bypassPermissions",
        slash_commands: [],
        output_style: "default",
        skills: [],
        plugins: [],
        session_id: durableSessionId,
        uuid: "resume-init",
      } as unknown as SDKMessage);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      const threadStartedEvents = runtimeEvents.filter((event) => event.type === "thread.started");
      assert.equal(threadStartedEvents.length, 1);
      const threadStarted = threadStartedEvents[0];
      assert.equal(threadStarted?.type, "thread.started");
      if (threadStarted?.type === "thread.started") {
        assert.deepEqual(threadStarted.payload, {
          providerThreadId: durableSessionId,
        });
      }

      const activeSessions = yield* adapter.listSessions();
      const resumeCursor = activeSessions[0]?.resumeCursor as
        | {
            readonly resume?: string;
          }
        | undefined;
      assert.equal(resumeCursor?.resume, durableSessionId);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("uses an app-generated Claude session id for fresh sessions", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      const createInput = harness.getLastCreateQueryInput();
      const sessionResumeCursor = session.resumeCursor as {
        threadId?: string;
        resume?: string;
        turnCount?: number;
      };
      assert.equal(sessionResumeCursor.threadId, THREAD_ID);
      assert.equal(typeof sessionResumeCursor.resume, "string");
      assert.equal(sessionResumeCursor.turnCount, 0);
      assert.match(
        sessionResumeCursor.resume ?? "",
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      assert.equal(createInput?.options.resume, undefined);
      assert.equal(createInput?.options.sessionId, sessionResumeCursor.resume);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "supports rollbackThread by trimming in-memory turns and preserving earlier turns",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
        });

        const firstTurn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "first",
          attachments: [],
        });

        const firstCompletedFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-rollback",
          uuid: "result-first",
        } as unknown as SDKMessage);

        const firstCompleted = yield* Fiber.join(firstCompletedFiber);
        assert.equal(firstCompleted._tag, "Some");
        if (firstCompleted._tag === "Some" && firstCompleted.value.type === "turn.completed") {
          assert.equal(String(firstCompleted.value.turnId), String(firstTurn.turnId));
        }

        const secondTurn = yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "second",
          attachments: [],
        });

        const secondCompletedFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: "sdk-session-rollback",
          uuid: "result-second",
        } as unknown as SDKMessage);

        const secondCompleted = yield* Fiber.join(secondCompletedFiber);
        assert.equal(secondCompleted._tag, "Some");
        if (secondCompleted._tag === "Some" && secondCompleted.value.type === "turn.completed") {
          assert.equal(String(secondCompleted.value.turnId), String(secondTurn.turnId));
        }

        const threadBeforeRollback = yield* adapter.readThread(session.threadId);
        assert.equal(threadBeforeRollback.turns.length, 2);

        const rolledBack = yield* adapter.rollbackThread(session.threadId, 1);
        assert.equal(rolledBack.turns.length, 1);
        assert.equal(rolledBack.turns[0]?.id, firstTurn.turnId);

        const threadAfterRollback = yield* adapter.readThread(session.threadId);
        assert.equal(threadAfterRollback.turns.length, 1);
        assert.equal(threadAfterRollback.turns[0]?.id, firstTurn.turnId);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("updates model on sendTurn when model override is provided", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
        attachments: [],
      });

      assert.deepEqual(harness.query.setModelCalls, ["claude-opus-4-6"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("updates model on sendTurn for the adapter's bound custom instance id", () => {
    const customInstanceId = ProviderInstanceId.make("claude_openrouter");
    const harness = makeHarness({ instanceId: customInstanceId });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: {
          instanceId: customInstanceId,
          model: "openai/gpt-5.5",
        },
        attachments: [],
      });

      assert.deepEqual(harness.query.setModelCalls, ["openai/gpt-5.5"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect(
    "does not re-set the Claude model when the session already uses the same effective API model",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const modelSelection = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        };

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          modelSelection,
          runtimeMode: "full-access",
        });

        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello",
          modelSelection,
          attachments: [],
        });
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "hello again",
          modelSelection,
          attachments: [],
        });

        assert.deepEqual(harness.query.setModelCalls, []);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  for (const outcome of [
    "applied",
    "rejected",
    "flags rejected",
    "flags timeout",
    "timeout",
    "cancelled",
    "plan",
  ] as const) {
    it.effect("keeps the active Claude model stable and updates the next wake - " + outcome, () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const first = { instanceId, model: "claude-sonnet-4-6" };
        const next = { instanceId, model: "claude-opus-4-6" };
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          modelSelection: first,
        });
        const prompt = { threadId, input: "Build", attachments: [] };
        yield* adapter.sendTurn({
          ...prompt,
          modelSelection: first,
          interactionMode: outcome === "plan" ? "plan" : "default",
        });
        const changed = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const models: string[] = [];
        harness.query.setModel = async (id) => {
          models.push(String(id));
          if (models.length !== 1 || outcome.startsWith("flags")) return;
          changed.resolve();
          if (outcome === "rejected") throw new Error("unavailable");
          await release.promise;
        };
        let flagUpdates = 0;
        harness.query.applyFlagSettings = async () => {
          if (++flagUpdates !== 1 || !outcome.startsWith("flags")) return;
          changed.resolve();
          if (outcome === "flags rejected") throw new Error("flags unavailable");
          await release.promise;
        };
        yield* adapter.applyModelSelection!(threadId, { ...next, model: "claude-haiku-4-5" });
        yield* adapter.applyModelSelection!(threadId, next);
        if (outcome === "cancelled") yield* adapter.applyModelSelection!(threadId, first);
        assert.deepEqual(models, []);
        const wake = yield* adapter.streamEvents.pipe(
          Stream.filter((e) => e.type === "turn.started" && !!e.payload.backgroundWake),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        const emit = (payload: Record<string, unknown>) =>
          harness.query.emit({
            session_id: "live",
            ...payload,
          } as unknown as SDKMessage);
        emit({ type: "result", uuid: "done", subtype: "success", is_error: false, errors: [] });
        emit({
          type: "assistant",
          uuid: "extra",
          parent_tool_use_id: null,
          message: { role: "assistant", content: [{ type: "text", text: "Built" }] },
        });
        const skipped = outcome === "plan" || outcome === "cancelled";
        if (!skipped) {
          yield* Effect.promise(() => changed.promise);
          if (outcome.endsWith("timeout")) yield* TestClock.adjust("11 seconds");
        }
        release.resolve();
        const [started] = Array.from(yield* Fiber.join(wake));
        assert.equal(started?.type, "turn.started");
        if (started?.type === "turn.started")
          assert.equal(
            started.payload.backgroundWake?.model,
            outcome === "applied" ? next.model : first.model,
          );
        assert.deepEqual(models, skipped ? [] : [next.model]);
        yield* adapter.sendTurn({ ...prompt, input: "Next", modelSelection: next });
        assert.deepEqual(
          models,
          skipped || outcome === "applied" ? [next.model] : [next.model, next.model],
        );
        assert.equal(flagUpdates, outcome.startsWith("flags") ? 2 : 1);
      }).pipe(Effect.provide(harness.layer));
    });
  }

  it.effect(
    "serializes an explicit send behind the settled Claude selection and restores its own model",
    () => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const original = { instanceId, model: "claude-sonnet-4-6" };
        const later = { instanceId, model: "claude-opus-4-6" };
        const { threadId } = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode: "full-access",
          modelSelection: original,
        });
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const models: string[] = [];
        harness.query.setModel = async (id) => {
          models.push(String(id));
          if (models.length === 1) {
            entered.resolve();
            await release.promise;
          }
        };
        yield* adapter.applyModelSelection!(threadId, {
          ...later,
          instanceId: ProviderInstanceId.make("other"),
        });
        assert.deepEqual(models, []);
        yield* adapter.applyModelSelection!(threadId, later);
        yield* Effect.promise(() => entered.promise);
        const sending = yield* adapter
          .sendTurn({
            threadId,
            input: "A queued message",
            attachments: [],
            modelSelection: original,
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.deepEqual(models, [later.model]);
        release.resolve();
        yield* Fiber.join(sending);
        assert.deepEqual(models, [later.model, original.model]);
        assert.equal((yield* adapter.listSessions())[0]?.model, original.model);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("re-sets the Claude model when the effective API model changes", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        modelSelection: createModelSelection(
          ProviderInstanceId.make("claudeAgent"),
          "claude-opus-4-6",
          [{ id: "contextWindow", value: "1m" }],
        ),
        attachments: [],
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello again",
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-4-6",
        },
        attachments: [],
      });

      assert.deepEqual(harness.query.setModelCalls, ["claude-opus-4-6[1m]", "claude-opus-4-6"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("sets plan permission mode on sendTurn when interactionMode is plan", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this for me",
        interactionMode: "plan",
        attachments: [],
      });

      assert.deepEqual(harness.query.setPermissionModeCalls, ["plan"]);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect.each<{ runtimeMode: RuntimeMode; expectedBase: PermissionMode }>([
    { runtimeMode: "full-access", expectedBase: "bypassPermissions" },
    { runtimeMode: "approval-required", expectedBase: "default" },
    { runtimeMode: "auto-accept-edits", expectedBase: "acceptEdits" },
  ])(
    "restores $expectedBase permission mode after plan turn ($runtimeMode)",
    ({ runtimeMode, expectedBase }) => {
      const harness = makeHarness();
      return Effect.gen(function* () {
        const adapter = yield* ClaudeAdapter;

        const session = yield* adapter.startSession({
          threadId: THREAD_ID,
          provider: ProviderDriverKind.make("claudeAgent"),
          runtimeMode,
        });

        // First turn in plan mode
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "plan this",
          interactionMode: "plan",
          attachments: [],
        });

        // Complete the turn so we can send another
        const turnCompletedFiber = yield* Stream.filter(
          adapter.streamEvents,
          (event) => event.type === "turn.completed",
        ).pipe(Stream.runHead, Effect.forkChild);

        harness.query.emit({
          type: "result",
          subtype: "success",
          is_error: false,
          errors: [],
          session_id: `sdk-session-${runtimeMode}`,
          uuid: `result-${runtimeMode}`,
        } as unknown as SDKMessage);

        yield* Fiber.join(turnCompletedFiber);

        // Second turn back to default
        yield* adapter.sendTurn({
          threadId: session.threadId,
          input: "now do it",
          interactionMode: "default",
          attachments: [],
        });

        assert.deepEqual(harness.query.setPermissionModeCalls, ["plan", expectedBase]);
      }).pipe(
        Effect.provideService(Random.Random, makeDeterministicRandomService()),
        Effect.provide(harness.layer),
      );
    },
  );

  it.effect("does not call setPermissionMode when interactionMode is absent", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      assert.deepEqual(harness.query.setPermissionModeCalls, []);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("captures ExitPlanMode as a proposed plan and denies auto-exit", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "ExitPlanMode",
        {
          plan: "# Ship it\n\n- one\n- two",
          allowedPrompts: [{ tool: "Bash", prompt: "run tests" }],
        },
        {
          signal: new AbortController().signal,
          toolUseID: "tool-exit-1",
        },
      );

      const proposedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(proposedEvent._tag, "Some");
      if (proposedEvent._tag !== "Some") {
        return;
      }
      assert.equal(proposedEvent.value.type, "turn.proposed.completed");
      if (proposedEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(proposedEvent.value.payload.planMarkdown, "# Ship it\n\n- one\n- two");
      assert.deepEqual(proposedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-exit-1"),
      });

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "deny");
      const deniedResult = permissionResult as PermissionResult & {
        message?: string;
      };
      assert.equal(deniedResult.message?.includes("captured your proposed plan"), true);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("extracts proposed plans from assistant ExitPlanMode snapshots", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "plan this",
        interactionMode: "plan",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      const proposedEventFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.proposed.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      harness.query.emit({
        type: "assistant",
        session_id: "sdk-session-exit-plan",
        uuid: "assistant-exit-plan",
        parent_tool_use_id: null,
        message: {
          model: "claude-opus-4-6",
          id: "msg-exit-plan",
          type: "message",
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tool-exit-2",
              name: "ExitPlanMode",
              input: {
                plan: "# Final plan\n\n- capture it",
              },
            },
          ],
          stop_reason: null,
          stop_sequence: null,
          usage: {},
        },
      } as unknown as SDKMessage);

      const proposedEvent = yield* Fiber.join(proposedEventFiber);
      assert.equal(proposedEvent._tag, "Some");
      if (proposedEvent._tag !== "Some") {
        return;
      }
      assert.equal(proposedEvent.value.type, "turn.proposed.completed");
      if (proposedEvent.value.type !== "turn.proposed.completed") {
        return;
      }
      assert.equal(proposedEvent.value.payload.planMarkdown, "# Final plan\n\n- capture it");
      assert.deepEqual(proposedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-exit-2"),
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("routes Claude resume compaction through the shared user-input UI", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;
      const session = yield* adapter.startSession({
        threadId: RESUME_THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        resumeCursor: { resume: "550e8400-e29b-41d4-a716-446655440000" },
        runtimeMode: "full-access",
      });
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const onUserDialog = harness.getLastCreateQueryInput()?.options.onUserDialog;
      assert.equal(typeof onUserDialog, "function");
      if (!onUserDialog) return;

      const dialogPromise = onUserDialog(
        {
          dialogKind: "resume_return",
          payload: { sessionAgeMinutes: 145, estimatedTokens: 275123 },
        },
        { signal: new AbortController().signal },
      );

      const requested = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requested._tag, "Some");
      if (requested._tag !== "Some" || requested.value.type !== "user-input.requested") return;
      const question = requested.value.payload.questions[0];
      assert.equal(question?.header, "Resume session");
      assert.match(question?.question ?? "", /2h 25m/);
      assert.match(question?.question ?? "", /275,123 tokens/);
      assert.deepEqual(
        question?.options.map((option) => option.label),
        ["Compact and continue", "Keep full history", "Don't ask again"],
      );
      if (!question || !requested.value.requestId) return;

      yield* adapter.respondToUserInput(
        session.threadId,
        ApprovalRequestId.make(requested.value.requestId),
        { [question.id]: "Compact and continue" },
      );

      const resolved = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolved._tag, "Some");
      if (resolved._tag === "Some") assert.equal(resolved.value.type, "user-input.resolved");
      assert.deepEqual(yield* Effect.promise(() => dialogPromise), {
        behavior: "completed",
        result: "compact",
      });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("handles AskUserQuestion via user-input.requested/resolved lifecycle", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // Start session in approval-required mode so canUseTool fires.
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      // Drain the session startup events (started, configured, state.changed).
      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "question turn",
        attachments: [],
      });
      yield* Stream.take(adapter.streamEvents, 1).pipe(Stream.runDrain);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-user-input-1",
        uuid: "stream-user-input-thread",
        parent_tool_use_id: null,
        event: {
          type: "message_start",
          message: {
            id: "msg-user-input-thread",
          },
        },
      } as unknown as SDKMessage);

      const threadStarted = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(threadStarted._tag, "Some");
      if (threadStarted._tag !== "Some" || threadStarted.value.type !== "thread.started") {
        return;
      }

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      // Simulate Claude calling AskUserQuestion with structured questions.
      const askInput = {
        questions: [
          {
            question: "Which framework?",
            header: "Framework",
            options: [
              { label: "React", description: "React.js" },
              { label: "Vue", description: "Vue.js" },
            ],
            multiSelect: false,
          },
        ],
      };

      const permissionPromise = canUseTool("AskUserQuestion", askInput, {
        signal: new AbortController().signal,
        toolUseID: "tool-ask-1",
      });

      // The adapter should emit a user-input.requested event.
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some") {
        return;
      }
      assert.equal(requestedEvent.value.type, "user-input.requested");
      if (requestedEvent.value.type !== "user-input.requested") {
        return;
      }
      const requestId = requestedEvent.value.requestId;
      assert.equal(typeof requestId, "string");
      assert.equal(requestedEvent.value.payload.questions.length, 1);
      assert.equal(requestedEvent.value.payload.questions[0]?.question, "Which framework?");
      // Regression for #2388: `id` must equal the full question text so the
      // UI's draft-answer key matches what the SDK looks up downstream.
      assert.equal(requestedEvent.value.payload.questions[0]?.id, "Which framework?");
      assert.deepEqual(requestedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-ask-1"),
      });

      // Respond with the user's answers.
      yield* adapter.respondToUserInput(session.threadId, ApprovalRequestId.make(requestId!), {
        "Which framework?": "React",
      });

      // The adapter should emit a user-input.resolved event.
      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolvedEvent._tag, "Some");
      if (resolvedEvent._tag !== "Some") {
        return;
      }
      assert.equal(resolvedEvent.value.type, "user-input.resolved");
      if (resolvedEvent.value.type !== "user-input.resolved") {
        return;
      }
      assert.deepEqual(resolvedEvent.value.payload.answers, {
        "Which framework?": "React",
      });
      assert.deepEqual(resolvedEvent.value.providerRefs, {
        providerItemId: ProviderItemId.make("tool-ask-1"),
      });

      // The canUseTool promise should resolve with the answers in SDK format.
      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
      const updatedInput = (permissionResult as { updatedInput: Record<string, unknown> })
        .updatedInput;
      assert.deepEqual(updatedInput.answers, { "Which framework?": "React" });
      // Original questions should be passed through.
      assert.deepEqual(updatedInput.questions, askInput.questions);

      // Compatibility check for #2388: the answers shape we hand to the SDK
      // must produce a non-empty rendered tool_result on BOTH SDK iteration
      // patterns we have seen, so we don't regress the issue and we don't
      // break users still on the older Claude CLI.
      const sdkAnswers = updatedInput.answers as Record<string, unknown>;
      const sdkQuestions = updatedInput.questions as ReadonlyArray<{
        readonly question: string;
      }>;

      // Claude CLI 2.1.119 — key-agnostic Object.entries iteration. Any key
      // works here, but it must at least round-trip into a non-empty string.
      const v119Rendered = Object.entries(sdkAnswers)
        .map(([key, value]) => `"${key}"="${String(value)}"`)
        .join(", ");
      assert.equal(v119Rendered, '"Which framework?"="React"');

      // Claude CLI 2.1.121 — lookup by full question text. This is the path
      // that regressed in #2388 when the answers were keyed by `header`.
      const v121Rendered = sdkQuestions
        .map(({ question }) => {
          const answer = sdkAnswers[question];
          return answer === undefined ? null : `"${question}"="${String(answer)}"`;
        })
        .filter((entry): entry is string => entry !== null)
        .join(", ");
      assert.notEqual(v121Rendered, "", "Expected non-empty SDK 2.1.121 tool_result (#2388)");
      assert.equal(v121Rendered, '"Which framework?"="React"');
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("routes AskUserQuestion through user-input flow even in full-access mode", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      // In full-access mode, regular tools are auto-approved.
      // AskUserQuestion should still go through the user-input flow.
      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const askInput = {
        questions: [
          {
            question: "Deploy to which env?",
            header: "Env",
            options: [
              { label: "Staging", description: "Staging environment" },
              { label: "Production", description: "Production environment" },
            ],
            multiSelect: false,
          },
        ],
      };

      const permissionPromise = canUseTool("AskUserQuestion", askInput, {
        signal: new AbortController().signal,
        toolUseID: "tool-ask-2",
      });

      // Should still get user-input.requested even in full-access mode.
      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      const requestId = requestedEvent.value.requestId;

      yield* adapter.respondToUserInput(session.threadId, ApprovalRequestId.make(requestId!), {
        "Deploy to which env?": "Staging",
      });

      // Drain the resolved event.
      yield* Stream.runHead(adapter.streamEvents);

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.equal((permissionResult as PermissionResult).behavior, "allow");
      const updatedInput = (permissionResult as { updatedInput: Record<string, unknown> })
        .updatedInput;
      assert.deepEqual(updatedInput.answers, { "Deploy to which env?": "Staging" });
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("denies AskUserQuestion when the waiting turn is aborted", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const createInput = harness.getLastCreateQueryInput();
      const canUseTool = createInput?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const controller = new AbortController();
      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Continue?",
              header: "Continue",
              options: [{ label: "Yes", description: "Proceed" }],
              multiSelect: false,
            },
          ],
        },
        {
          signal: controller.signal,
          toolUseID: "tool-ask-abort",
        },
      );

      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(requestedEvent._tag, "Some");
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }
      assert.equal(requestedEvent.value.threadId, session.threadId);

      controller.abort();

      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      assert.equal(resolvedEvent._tag, "Some");
      if (resolvedEvent._tag !== "Some" || resolvedEvent.value.type !== "user-input.resolved") {
        assert.fail("Expected user-input.resolved event");
        return;
      }
      assert.deepEqual(resolvedEvent.value.payload.answers, {});

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.deepEqual(permissionResult, {
        behavior: "deny",
        message: "User cancelled tool execution.",
      } satisfies PermissionResult);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("denies AskUserQuestion when the signal aborted before the listener registered", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const runtimeEventsFiber = yield* Stream.take(adapter.streamEvents, 2).pipe(
        Stream.runCollect,
        Effect.forkChild,
      );

      // Abort before the call so the adapter's listener registration can
      // never observe the abort event, only the recheck can.
      const controller = new AbortController();
      controller.abort();
      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Continue?",
              header: "Continue",
              options: [{ label: "Yes", description: "Proceed" }],
              multiSelect: false,
            },
          ],
        },
        {
          signal: controller.signal,
          toolUseID: "tool-ask-pre-aborted",
        },
      );

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.deepEqual(permissionResult, {
        behavior: "deny",
        message: "User cancelled tool execution.",
      } satisfies PermissionResult);

      const runtimeEvents = Array.from(yield* Fiber.join(runtimeEventsFiber));
      assert.deepEqual(
        runtimeEvents.map((event) => event.type),
        ["user-input.requested", "user-input.resolved"],
      );
      const resolvedEvent = runtimeEvents[1];
      if (resolvedEvent?.type === "user-input.resolved") {
        assert.deepEqual(resolvedEvent.payload.answers, {});
      }
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("stopping a session settles pending user-input waits", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "approval-required",
      });

      yield* Stream.take(adapter.streamEvents, 3).pipe(Stream.runDrain);

      const canUseTool = harness.getLastCreateQueryInput()?.options.canUseTool;
      assert.equal(typeof canUseTool, "function");
      if (!canUseTool) {
        return;
      }

      const permissionPromise = canUseTool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Continue?",
              header: "Continue",
              options: [{ label: "Yes", description: "Proceed" }],
              multiSelect: false,
            },
          ],
        },
        { signal: new AbortController().signal, toolUseID: "tool-ask-stop" },
      );

      const requestedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (requestedEvent._tag !== "Some" || requestedEvent.value.type !== "user-input.requested") {
        assert.fail("Expected user-input.requested event");
        return;
      }

      // The session dies while the question is still on screen.
      yield* adapter.stopSession(THREAD_ID);

      const resolvedEvent = yield* Stream.runHead(adapter.streamEvents);
      if (resolvedEvent._tag !== "Some" || resolvedEvent.value.type !== "user-input.resolved") {
        assert.fail("Expected user-input.resolved event");
        return;
      }
      assert.deepEqual(resolvedEvent.value.payload.answers, {});

      const permissionResult = yield* Effect.promise(() => permissionPromise);
      assert.deepEqual(permissionResult, {
        behavior: "deny",
        message: "User cancelled tool execution.",
      } satisfies PermissionResult);
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });

  it.effect("writes provider-native observability records when enabled", () => {
    const nativeEvents: Array<{
      event?: {
        provider?: string;
        method?: string;
        threadId?: string;
        turnId?: string;
      };
    }> = [];
    const nativeThreadIds: Array<string | null> = [];
    const harness = makeHarness({
      nativeEventLogger: {
        filePath: "memory://claude-native-events",
        write: (event, threadId) => {
          nativeEvents.push(event as (typeof nativeEvents)[number]);
          nativeThreadIds.push(threadId ?? null);
          return Effect.void;
        },
        close: () => Effect.void,
      },
    });
    return Effect.gen(function* () {
      const adapter = yield* ClaudeAdapter;

      const session = yield* adapter.startSession({
        threadId: THREAD_ID,
        provider: ProviderDriverKind.make("claudeAgent"),
        runtimeMode: "full-access",
      });
      const turn = yield* adapter.sendTurn({
        threadId: session.threadId,
        input: "hello",
        attachments: [],
      });

      const turnCompletedFiber = yield* Stream.filter(
        adapter.streamEvents,
        (event) => event.type === "turn.completed",
      ).pipe(Stream.runHead, Effect.forkChild);

      harness.query.emit({
        type: "stream_event",
        session_id: "sdk-session-native-log",
        uuid: "stream-native-log",
        parent_tool_use_id: null,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: "hi",
          },
        },
      } as unknown as SDKMessage);

      harness.query.emit({
        type: "result",
        subtype: "success",
        is_error: false,
        errors: [],
        session_id: "sdk-session-native-log",
        uuid: "result-native-log",
      } as unknown as SDKMessage);

      const turnCompleted = yield* Fiber.join(turnCompletedFiber);
      assert.equal(turnCompleted._tag, "Some");

      assert.equal(nativeEvents.length > 0, true);
      assert.equal(
        nativeEvents.some((record) => record.event?.provider === "claudeAgent"),
        true,
      );
      assert.equal(
        nativeEvents.some(
          (record) =>
            String(
              (record.event as { readonly providerThreadId?: string } | undefined)
                ?.providerThreadId,
            ) === "sdk-session-native-log",
        ),
        true,
      );
      assert.equal(
        nativeEvents.some((record) => String(record.event?.turnId) === String(turn.turnId)),
        true,
      );
      assert.equal(
        nativeEvents.some(
          (record) => record.event?.method === "claude/stream_event/content_block_delta/text_delta",
        ),
        true,
      );
      assert.equal(
        nativeThreadIds.every((threadId) => threadId === String(THREAD_ID)),
        true,
      );
    }).pipe(
      Effect.provideService(Random.Random, makeDeterministicRandomService()),
      Effect.provide(harness.layer),
    );
  });
});
