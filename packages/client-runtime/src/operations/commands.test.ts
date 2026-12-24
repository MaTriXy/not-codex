import * as Stream from "effect/Stream";
import {
  CommandId,
  MessageId,
  EnvironmentId,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnId,
  type ClientOrchestrationCommand,
} from "@notcodex/contracts";
import { describe, expect, it } from "@effect/vitest";
import { RpcClientError } from "effect/unstable/rpc";
import * as Socket from "effect/unstable/socket/Socket";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import {
  type SupervisorConnectionState,
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcSession from "../rpc/session.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import {
  archiveThread,
  createProject,
  createSideChat,
  discardUnusedSideChat,
  controlQueue,
  cancelQueuedRun,
  queueThreadMessage,
  steerThreadMessage,
  interruptRun,
  settleThread,
  deliverSideChatTurn,
  startThreadTurn,
  stopThreadSession,
  unsettleThread,
} from "./commands.ts";

const TEST_CRYPTO_LAYER = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => new Uint8Array(size),
    digest: (_algorithm, data) => Effect.succeed(data),
  }),
);

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const makeSupervisor = Effect.fn("TestEnvironmentCommands.makeSupervisor")(function* (
  dispatched: ClientOrchestrationCommand[],
) {
  const client = {
    [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command: ClientOrchestrationCommand) =>
      Effect.sync(() => {
        dispatched.push(command);
        return { sequence: dispatched.length };
      }),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession.RpcSession = {
    client,
    configEvents: Stream.never,
    initialConfig: Effect.never,
    ready: Effect.void,
    probe: Effect.void,
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
});

describe("side chat delivery", () => {
  const threadId = ThreadId.make("child");
  const messageId = MessageId.make("first-question");
  const turn = {
    commandId: CommandId.make("start"),
    message: { messageId, role: "user", text: "question", attachments: [] },
    runtimeMode: "approval-required",
    interactionMode: "default",
    messageDispatchSource: "web",
  } as const;

  it.effect("sends only a guarded side chat cleanup command", () =>
    Effect.gen(function* () {
      const calls: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(calls);
      const input = {
        threadId,
        parentThreadId: ThreadId.make("parent"),
        commandId: CommandId.make("close"),
      };
      yield* discardUnusedSideChat(input).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(calls).toEqual([{ ...input, type: "thread.side-chat.discard-unused" }]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("reuses the exact fork command on two new sessions and stops after a third loss", () =>
    Effect.gen(function* () {
      const calls: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor([]);
      const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      yield* SubscriptionRef.set<SupervisorConnectionState>(supervisor.state, {
        ...AVAILABLE_CONNECTION_STATE,
        desired: true,
        phase: "connected",
      });
      const client: WsRpcProtocolClient = {
        [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command: ClientOrchestrationCommand) =>
          Effect.gen(function* () {
            calls.push(command);
            yield* SubscriptionRef.set(supervisor.session, Option.some({ ...session, client }));
            return yield* new RpcClientError.RpcClientError({
              reason: new Socket.SocketCloseError({ code: 1006 }),
            });
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(supervisor.session, Option.some({ ...session, client }));
      yield* createSideChat({ threadId, sourceThreadId: ThreadId.make("parent") }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );
      expect(calls).toHaveLength(3);
      expect(calls[0]).toMatchObject({ type: "thread.side-chat.create", threadId });
      expect(calls[1]).toEqual(calls[0]);
      expect(calls[2]).toEqual(calls[0]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );
  for (const loss of ["interruption", "socket close"] as const) {
    it.effect(`confirms a lost reply after ${loss} without sending twice`, () =>
      Effect.gen(function* () {
        const supervisor = yield* makeSupervisor([]);
        const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
        const calls: string[] = [];
        const replacement = {
          ...session,
          client: {
            [ORCHESTRATION_WS_METHODS.getRunHistory]: (input: { threadId: string }) => {
              calls.push("read " + input.threadId);
              return Effect.succeed({ runs: [{ threadId, userMessageId: messageId }] });
            },
          } as unknown as WsRpcProtocolClient,
        };
        const first = {
          ...session,
          client: {
            [ORCHESTRATION_WS_METHODS.dispatchCommand]: (command: ClientOrchestrationCommand) =>
              Effect.gen(function* () {
                calls.push(command.type);
                yield* SubscriptionRef.set(supervisor.session, Option.some(replacement));
                if (loss === "interruption") return yield* Effect.interrupt;
                return yield* new RpcClientError.RpcClientError({
                  reason: new Socket.SocketCloseError({ code: 1006 }),
                });
              }),
          } as unknown as WsRpcProtocolClient,
        };
        yield* SubscriptionRef.set<SupervisorConnectionState>(supervisor.state, {
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          phase: "connected",
        });
        yield* SubscriptionRef.set(supervisor.session, Option.some(first));
        const accepted = yield* deliverSideChatTurn({ type: "send", threadId, turn }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        expect(accepted).toBe(true);
        expect(calls).toEqual(["message.dispatch", "read child"]);
      }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
    );
  }
  it.effect("returns a definite rejection without waiting for another connection", () =>
    Effect.gen(function* () {
      const supervisor = yield* makeSupervisor([]);
      const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const error = new OrchestrationDispatchCommandError({ message: "Archived side chat" });
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({
          ...session,
          client: {
            [ORCHESTRATION_WS_METHODS.dispatchCommand]: () => Effect.fail(error),
          } as unknown as WsRpcProtocolClient,
        }),
      );
      const rejected = yield* deliverSideChatTurn({ type: "send", threadId, turn }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );
      expect(rejected).toBe(error);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );
  it.effect("never treats another run, another thread or a failed read as acceptance", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      const session = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      for (const history of [
        Effect.succeed({
          runs: [
            { threadId, userMessageId: "other" },
            { threadId: "other", userMessageId: messageId },
          ],
        }),
        Effect.succeed({ runs: [] }),
        Effect.fail(
          new RpcClientError.RpcClientError({
            reason: new Socket.SocketCloseError({ code: 1006 }),
          }),
        ),
      ]) {
        yield* SubscriptionRef.set(
          supervisor.session,
          Option.some({
            ...session,
            client: {
              ...session.client,
              [ORCHESTRATION_WS_METHODS.getRunHistory]: () => history,
            } as unknown as WsRpcProtocolClient,
          }),
        );
        expect(
          yield* deliverSideChatTurn({ type: "confirm", threadId, messageId }).pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          ),
        ).toBe(false);
      }
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );
});

describe("environment commands", () => {
  it.effect(
    "uses V2 on capable environments and preserves the old bootstrap and fallback commands",
    () =>
      Effect.gen(function* () {
        const dispatched: ClientOrchestrationCommand[] = [];
        const supervisor = yield* makeSupervisor(dispatched);
        const input = {
          commandId: CommandId.make("send-1"),
          threadId: ThreadId.make("thread-1"),
          message: {
            messageId: MessageId.make("message-1"),
            role: "user",
            text: "send",
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          titleSeed: "Title",
          sourceProposedPlan: { threadId: ThreadId.make("source"), planId: "plan-1" },
        } as const;
        for (const options of [
          {},
          { messageDispatchSource: "web" },
          { messageDispatchSource: "web", bootstrap: { runSetupScript: true } },
        ] as const) {
          yield* startThreadTurn({ ...input, ...options }).pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          );
        }
        expect(dispatched[0]).toMatchObject({ type: "thread.turn.start", message: input.message });
        expect(dispatched[1]).toEqual({
          type: "message.dispatch",
          commandId: "send-1",
          threadId: "thread-1",
          messageId: "message-1",
          text: "send",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
          titleSeed: "Title",
          sourcePlanRef: input.sourceProposedPlan,
        });
        expect(dispatched[2]).toMatchObject({
          type: "thread.turn.start",
          bootstrap: { runSetupScript: true },
        });
        expect(dispatched[2]).not.toHaveProperty("messageDispatchSource");
      }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("sends a project root launch or existing checkout only when advertised", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      for (const source of ["mobile", "web"] as const) {
        for (const [deferredRootLaunch, deferredExistingWorktreeLaunch, worktreePath] of [
          [true, false, null],
          [false, true, null],
          [true, false, "/tmp/existing"],
          [false, true, "/tmp/existing"],
        ] as const) {
          yield* startThreadTurn({
            threadId: ThreadId.make("root-draft"),
            commandId: CommandId.make("root-turn"),
            runtimeMode: "approval-required",
            interactionMode: "default",
            message: {
              messageId: MessageId.make("root-message"),
              role: "user",
              text: "Hello",
              attachments: [],
            },
            messageDispatchSource: source,
            deferredRootLaunch,
            deferredExistingWorktreeLaunch,
            bootstrap: {
              createThread: {
                projectId: ProjectId.make("p"),
                title: "Root",
                branch: "main",
                worktreePath,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5-codex",
                },
                runtimeMode: "approval-required",
                interactionMode: "default",
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            },
          }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
          const sent = dispatched.at(-1);
          if (worktreePath ? deferredExistingWorktreeLaunch : deferredRootLaunch)
            expect(sent).toMatchObject({
              type: "message.dispatch",
              creationSource: source,
              dispatchMode: {
                type: "defer_start",
                workspaceStrategy: worktreePath
                  ? { type: "existing_worktree", branch: "main", worktreePath }
                  : { type: "root", branch: "main" },
                runSetupScript: false,
              },
            });
          else
            expect(sent).toMatchObject({
              type: "thread.turn.start",
              bootstrap: { createThread: { worktreePath } },
            });
          expect(sent).not.toHaveProperty("deferredRootLaunch");
          expect(sent).not.toHaveProperty("deferredExistingWorktreeLaunch");
        }
      }
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("defers new worktrees only when advertised and preserves mobile images", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      const image = {
        type: "image",
        name: "test.png",
        mimeType: "image/png",
        sizeBytes: 1,
        dataUrl: "data:image/png;base64,AA==",
      } as const;
      const createThread = {
        projectId: ProjectId.make("project"),
        title: "Draft",
        branch: "main",
        worktreePath: null,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: "2026-01-01T00:00:00.000Z",
      } as const;
      for (const source of ["web", "mobile"] as const) {
        for (const deferredWorktreeLaunch of [false, true]) {
          yield* startThreadTurn({
            threadId: ThreadId.make("draft"),
            commandId: CommandId.make("creation"),
            runtimeMode: createThread.runtimeMode,
            interactionMode: createThread.interactionMode,
            message: {
              messageId: MessageId.make("initial"),
              role: "user",
              text: "Send",
              attachments: [image],
            },
            bootstrap: {
              createThread,
              prepareWorktree: {
                projectCwd: "/local/only",
                baseBranch: "main",
                branch: "notcodex/01234567",
                startFromOrigin: true,
              },
              runSetupScript: true,
            },
            messageDispatchSource: source,
            deferredWorktreeLaunch,
          }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
          const sent = dispatched.at(-1);
          if (deferredWorktreeLaunch) {
            expect(sent).toMatchObject({
              type: "message.dispatch",
              creationSource: source,
              attachments: [image],
              dispatchMode: {
                type: "defer_start",
                workspaceStrategy: {
                  type: "worktree",
                  baseRef: "main",
                  branch: "notcodex/01234567",
                  startFromOrigin: true,
                },
                createThread: { projectId: "project" },
                runSetupScript: true,
              },
            });
            expect(sent).not.toHaveProperty("bootstrap");
            expect(sent).not.toHaveProperty("dispatchMode.workspaceStrategy.projectCwd");
          } else {
            expect(sent).toMatchObject({ type: "thread.turn.start", bootstrap: { createThread } });
            expect(sent).not.toHaveProperty("deferredWorktreeLaunch");
          }
        }
      }
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect(
    "uses the mobile creation source and preserves inline mobile images on the original protocol",
    () =>
      Effect.gen(function* () {
        const dispatched: ClientOrchestrationCommand[] = [];
        const supervisor = yield* makeSupervisor(dispatched);
        const base = {
          threadId: ThreadId.make("thread"),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          messageDispatchSource: "mobile",
        } as const;
        const image = {
          type: "image",
          name: "test.png",
          mimeType: "image/png",
          sizeBytes: 1,
          dataUrl: "data:image/png;base64,AA==",
        } as const;
        for (const attachments of [[], [image]]) {
          const name = attachments.length ? "image" : "text";
          yield* startThreadTurn({
            ...base,
            commandId: CommandId.make(name),
            message: {
              messageId: MessageId.make(name),
              role: "user",
              text: "test",
              attachments,
            },
          }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        }
        expect(dispatched[0]).toMatchObject({
          type: "message.dispatch",
          commandId: "text",
          messageId: "text",
          creationSource: "mobile",
        });
        expect(dispatched[1]).toMatchObject({
          type: "thread.turn.start",
          commandId: "image",
          message: { attachments: [image] },
        });
        expect(dispatched[1]).not.toHaveProperty("messageDispatchSource");
      }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  for (const creationSource of ["web", "mobile"] as const) {
    it.effect(`queues a ${creationSource} message without changing the default send mode`, () =>
      Effect.gen(function* () {
        const dispatched: ClientOrchestrationCommand[] = [];
        const supervisor = yield* makeSupervisor(dispatched);
        const input = {
          commandId: CommandId.make("later"),
          threadId: ThreadId.make("thread"),
          messageId: MessageId.make("waiting"),
          text: "later",
          attachments:
            creationSource === "mobile"
              ? [
                  {
                    type: "image" as const,
                    name: "picture.png",
                    mimeType: "image/png",
                    sizeBytes: 6,
                    dataUrl: "data:image/png;base64,cGl4ZWxz",
                  },
                ]
              : [],
          creationSource,
        } as const;
        const targetTurnId = TurnId.make("current-turn");
        yield* steerThreadMessage({
          ...input,
          commandId: CommandId.make("steer"),
          targetTurnId,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(dispatched.pop()).toEqual({
          ...input,
          commandId: "steer",
          type: "message.dispatch",
          createdBy: "user",
          dispatchMode: { type: "steer_active", targetTurnId },
        });
        yield* steerThreadMessage({
          ...input,
          commandId: CommandId.make("restart"),
          targetTurnId,
          restart: true,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(dispatched.pop()).toEqual({
          ...input,
          commandId: "restart",
          type: "message.dispatch",
          createdBy: "user",
          dispatchMode: { type: "restart_active", targetTurnId },
        });
        const sourceProviderInstanceId = ProviderInstanceId.make("from");
        yield* steerThreadMessage({
          ...input,
          targetTurnId,
          restart: true,
          sourceProviderInstanceId,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(dispatched.pop()).toMatchObject({
          type: "message.dispatch",
          dispatchMode: { type: "restart_active", targetTurnId, sourceProviderInstanceId },
        });
        yield* queueThreadMessage(input).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
        expect(dispatched).toEqual([
          {
            ...input,
            type: "message.dispatch",
            createdBy: "user",
            dispatchMode: { type: "queue_after_active" },
          },
        ]);
      }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
    );
  }
  it.effect("routes a workspace retry and queue releases with and without a selected message", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      const resume = {
        type: "queue.resume",
        threadId: ThreadId.make("thread"),
        commandId: CommandId.make("resume"),
      } as const;
      const start = {
        ...resume,
        type: "queued-run.start",
        commandId: CommandId.make("start"),
        runId: RunId.make("queued"),
      } as const;
      const retry = {
        ...start,
        type: "prepared-run.retry",
        commandId: CommandId.make("retry"),
      } as const;
      const promote = {
        ...resume,
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote"),
        queuedRunId: start.runId,
        targetTurnId: TurnId.make("active"),
      } as const;
      for (const command of [resume, start, retry, promote])
        yield* controlQueue(command).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );
      expect(dispatched).toEqual([resume, start, retry, promote]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("cancels a queued run by id without interrupting the provider", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      const input = {
        commandId: CommandId.make("cancel"),
        threadId: ThreadId.make("thread"),
        runId: RunId.make("queued"),
      };
      yield* cancelQueuedRun(input).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(dispatched).toEqual([{ ...input, type: "queued-run.cancel" }]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("keeps the target run ID when interrupting an active attempt", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);
      const input = {
        commandId: CommandId.make("stop"),
        threadId: ThreadId.make("thread"),
        runId: RunId.make("run"),
        reason: "stop",
      };
      yield* interruptRun(input).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(dispatched).toEqual([{ ...input, type: "run.interrupt" }]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("adds generated command metadata", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);

      const result = yield* createProject({
        projectId: ProjectId.make("project-1"),
        title: "Project",
        workspaceRoot: "/workspace/project",
        createdAt: "2026-06-06T00:00:00.000Z",
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(result).toEqual({ sequence: 1 });
      expect(dispatched).toEqual([
        {
          type: "project.create",
          commandId: "00000000-0000-4000-8000-000000000000",
          projectId: "project-1",
          title: "Project",
          workspaceRoot: "/workspace/project",
          createdAt: "2026-06-06T00:00:00.000Z",
        },
      ]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("preserves caller metadata for idempotent queued commands", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);

      yield* stopThreadSession({
        commandId: CommandId.make("queued-command"),
        threadId: ThreadId.make("thread-1"),
        createdAt: "2026-06-06T00:01:00.000Z",
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(dispatched).toEqual([
        {
          type: "thread.session.stop",
          commandId: "queued-command",
          threadId: "thread-1",
          createdAt: "2026-06-06T00:01:00.000Z",
        },
      ]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("does not add timestamps to commands without createdAt", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);

      yield* archiveThread({
        commandId: CommandId.make("archive-command"),
        threadId: ThreadId.make("thread-1"),
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(dispatched).toEqual([
        {
          type: "thread.archive",
          commandId: "archive-command",
          threadId: "thread-1",
        },
      ]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );

  it.effect("dispatches settle and unsettle commands without timestamps", () =>
    Effect.gen(function* () {
      const dispatched: ClientOrchestrationCommand[] = [];
      const supervisor = yield* makeSupervisor(dispatched);

      yield* settleThread({
        commandId: CommandId.make("settle-command"),
        threadId: ThreadId.make("thread-1"),
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      yield* unsettleThread({
        commandId: CommandId.make("unsettle-command"),
        threadId: ThreadId.make("thread-1"),
        reason: "user",
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(dispatched).toEqual([
        {
          type: "thread.settle",
          commandId: "settle-command",
          threadId: "thread-1",
        },
        {
          type: "thread.unsettle",
          commandId: "unsettle-command",
          threadId: "thread-1",
          reason: "user",
        },
      ]);
    }).pipe(Effect.provide(TEST_CRYPTO_LAYER)),
  );
});
