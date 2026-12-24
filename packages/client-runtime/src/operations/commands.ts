import {
  CommandId,
  WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  type ClientOrchestrationCommand,
  type ChatAttachment,
  type TurnId,
  type MessageId,
  type ThreadId,
  type ProviderInstanceId,
} from "@notcodex/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { RpcSession } from "../rpc/session.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import {
  type EnvironmentRpcFailure,
  type EnvironmentRpcSuccess,
  type EnvironmentRpcUnavailableError,
  isLostTransportCause,
  request,
} from "../rpc/client.ts";

type CommandType = ClientOrchestrationCommand["type"];
type CommandOf<T extends CommandType> = Extract<ClientOrchestrationCommand, { readonly type: T }>;
type CommandInput<T extends CommandType> = Omit<
  CommandOf<T>,
  "type" | "commandId" | "createdAt"
> & {
  readonly commandId?: CommandId;
} & ("createdAt" extends keyof CommandOf<T>
    ? {
        readonly createdAt?: CommandOf<T>["createdAt"];
      }
    : {});

export type CreateProjectInput = CommandInput<"project.create">;
export type RepairProjectWorkspaceInput = CommandInput<"project.workspace.repair">;
export type UpdateProjectInput = CommandInput<"project.meta.update">;
export type DeleteProjectInput = CommandInput<"project.delete">;
export type MergeBackInput = CommandInput<"thread.merge_back">;
export type ForkThreadInput = CommandInput<"thread.fork">;
export type CreateSideChatInput = CommandInput<"thread.side-chat.create">;
export type CreateThreadInput = CommandInput<"thread.create">;
export type DiscardUnusedSideChatInput = CommandInput<"thread.side-chat.discard-unused">;
export type DeleteThreadInput = CommandInput<"thread.delete">;
export type ArchiveThreadInput = CommandInput<"thread.archive">;
export type UnarchiveThreadInput = CommandInput<"thread.unarchive">;
export type SettleThreadInput = CommandInput<"thread.settle">;
export type UnsettleThreadInput = CommandInput<"thread.unsettle">;
export type SnoozeThreadInput = CommandInput<"thread.snooze">;
export type UnsnoozeThreadInput = CommandInput<"thread.unsnooze">;
export type PinThreadInput = CommandInput<"thread.pin">;
export type UnpinThreadInput = CommandInput<"thread.unpin">;
export type ReorderPinnedThreadInput = CommandInput<"thread.pin.reorder">;
export type UpdateThreadMetadataInput = CommandInput<"thread.meta.update">;
export type SetThreadRuntimeModeInput = CommandInput<"thread.runtime-mode.set">;
export type SetThreadInteractionModeInput = CommandInput<"thread.interaction-mode.set">;
export type StartThreadTurnInput = CommandInput<"thread.turn.start"> & {
  readonly deferredExistingWorktreeLaunch?: boolean | undefined;
  readonly deferredRootLaunch?: boolean | undefined;
  readonly deferredWorktreeLaunch?: boolean | undefined;
  readonly messageDispatchSource?: "web" | "mobile" | undefined;
};
export type QueueThreadMessageInput = Omit<
  CommandInput<"message.dispatch">,
  "createdBy" | "dispatchMode"
>;
export type SteerThreadMessageInput = QueueThreadMessageInput & {
  readonly targetTurnId: TurnId;
  readonly restart?: boolean;
  readonly sourceProviderInstanceId?: ProviderInstanceId;
};
export type SetThreadModelSelectionInput = CommandInput<"thread.model-selection.set">;
type WorkspaceMove = CommandInput<"thread.workspace.move">;
export type MoveThreadWorkspaceInput = Omit<WorkspaceMove, "projectId"> & {
  // Resolve No project only on submit. Opening the form must not create a project.
  readonly projectId: WorkspaceMove["projectId"] | null;
};
export type SwitchThreadProviderInput = CommandInput<"provider.switch">;
export type EditQueuedRunInput = CommandInput<"queued-run.edit">;
export type ControlQueueInput =
  | ({ type: "run.resume" } & CommandInput<"run.resume">)
  | ({ type: "prepared-run.retry" } & CommandInput<"prepared-run.retry">)
  | ({ type: "queue.resume" } & CommandInput<"queue.resume">)
  | ({
      type: "queued-message.promote-to-steer";
      targetTurnId: TurnId;
    } & CommandInput<"queued-message.promote-to-steer">)
  | ({ type: "queued-run.start" } & CommandInput<"queued-run.start">)
  | ({
      type: "thread.turn.interrupt";
      holdQueue: true;
      turnId: NonNullable<InterruptThreadTurnInput["turnId"]>;
    } & InterruptThreadTurnInput);
export type ReorderQueuedRunInput = CommandInput<"queued-run.reorder">;
export type CancelQueuedRunInput = CommandInput<"queued-run.cancel">;
export type InterruptRunInput = CommandInput<"run.interrupt">;
export type InterruptThreadTurnInput = CommandInput<"thread.turn.interrupt">;
export type RespondToThreadApprovalInput = CommandInput<"thread.approval.respond">;
export type RespondToThreadUserInputInput = CommandInput<"thread.user-input.respond">;
export type RevertThreadCheckpointInput = CommandInput<"thread.checkpoint.revert">;
export type StopThreadSessionInput = CommandInput<"thread.session.stop">;

type DispatchTag = typeof ORCHESTRATION_WS_METHODS.dispatchCommand;
type CommandEffect = Effect.Effect<
  EnvironmentRpcSuccess<DispatchTag>,
  EnvironmentRpcFailure<DispatchTag> | EnvironmentRpcUnavailableError,
  Crypto.Crypto | EnvironmentSupervisor
>;

function commandId(input: { readonly commandId?: CommandId }) {
  return Effect.gen(function* () {
    if (input.commandId !== undefined) {
      return input.commandId;
    }
    const crypto = yield* Crypto.Crypto;
    return yield* crypto.randomUUIDv4.pipe(Effect.orDie, Effect.map(CommandId.make));
  });
}

function timestampedCommandMetadata(input: {
  readonly commandId?: CommandId;
  readonly createdAt?: string;
}) {
  return Effect.all({
    commandId: commandId(input),
    createdAt:
      input.createdAt === undefined
        ? DateTime.now.pipe(Effect.map(DateTime.formatIso))
        : Effect.succeed(input.createdAt),
  });
}

function dispatch(command: ClientOrchestrationCommand) {
  return request(ORCHESTRATION_WS_METHODS.dispatchCommand, command);
}

export const createProject: (input: CreateProjectInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.createProject",
)(function* (input) {
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "project.create",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const updateProject: (input: UpdateProjectInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.updateProject",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "project.meta.update",
    commandId: yield* commandId(input),
  });
});

export const repairProjectWorkspace: (input: RepairProjectWorkspaceInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.repairProjectWorkspace")(function* (input) {
    return yield* dispatch({
      ...input,
      type: "project.workspace.repair",
      commandId: yield* commandId(input),
    });
  });

export const deleteProject: (input: DeleteProjectInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.deleteProject",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "project.delete",
    commandId: yield* commandId(input),
  });
});

export const createThread: (input: CreateThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.createThread",
)(function* (input) {
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "thread.create",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const mergeBack: (input: MergeBackInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.mergeBack",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.merge_back",
    ...(yield* timestampedCommandMetadata(input)),
  });
});

export const forkThread: (input: ForkThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.forkThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.fork",
    ...(yield* timestampedCommandMetadata(input)),
  });
});

// Observe the current session as well as future changes. Reconnection can
// finish before the failure reaches the original caller.
const waitForReplacement = Effect.fn("EnvironmentCommands.waitForReplacement")(function* (
  original: RpcSession,
) {
  const supervisor = yield* EnvironmentSupervisor;
  return yield* Effect.raceFirst(
    SubscriptionRef.changes(supervisor.session).pipe(
      Stream.filter((next) => Option.isSome(next) && next.value !== original),
      Stream.runHead,
      Effect.map(Option.isSome),
    ),
    SubscriptionRef.changes(supervisor.state).pipe(
      Stream.filter((state) => !state.desired || state.phase === "blocked"),
      Stream.runHead,
      Effect.as(false),
    ),
  ).pipe(Effect.timeoutOption(10_000), Effect.map(Option.getOrElse(() => false)));
});

export const createSideChat: (input: CreateSideChatInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.createSideChat",
)(function* (input) {
  // Fork creation is receipt-backed. Keep every field stable across sockets.
  const fork = dispatch({
    ...input,
    type: "thread.side-chat.create",
    ...(yield* timestampedCommandMetadata(input)),
  });
  const supervisor = yield* EnvironmentSupervisor;
  for (let retry = 0; ; retry++) {
    const session = yield* SubscriptionRef.get(supervisor.session);
    const result = yield* Effect.exit(fork);
    if (Exit.isSuccess(result)) return result.value;
    if (
      retry >= 2 ||
      Option.isNone(session) ||
      !isLostTransportCause(result.cause) ||
      !(yield* waitForReplacement(session.value))
    )
      return yield* result;
  }
});

export const discardUnusedSideChat: (input: DiscardUnusedSideChatInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.discardUnusedSideChat")(function* (input) {
    return yield* dispatch({
      ...input,
      type: "thread.side-chat.discard-unused",
      commandId: yield* commandId(input),
    });
  });

export const deleteThread: (input: DeleteThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.deleteThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.delete",
    commandId: yield* commandId(input),
  });
});

export const archiveThread: (input: ArchiveThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.archiveThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.archive",
    commandId: yield* commandId(input),
  });
});

export const unarchiveThread: (input: UnarchiveThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.unarchiveThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.unarchive",
    commandId: yield* commandId(input),
  });
});

export const settleThread: (input: SettleThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.settleThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.settle",
    commandId: yield* commandId(input),
  });
});

export const unsettleThread: (input: UnsettleThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.unsettleThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.unsettle",
    commandId: yield* commandId(input),
  });
});

export const snoozeThread: (input: SnoozeThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.snoozeThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.snooze",
    commandId: yield* commandId(input),
  });
});

export const unsnoozeThread: (input: UnsnoozeThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.unsnoozeThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.unsnooze",
    commandId: yield* commandId(input),
  });
});

export const pinThread: (input: PinThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.pinThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.pin",
    commandId: yield* commandId(input),
  });
});

export const unpinThread: (input: UnpinThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.unpinThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.unpin",
    commandId: yield* commandId(input),
  });
});

export const reorderPinnedThread: (input: ReorderPinnedThreadInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.reorderPinnedThread",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.pin.reorder",
    commandId: yield* commandId(input),
  });
});

export const updateThreadMetadata: (input: UpdateThreadMetadataInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.updateThreadMetadata",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "thread.meta.update",
    commandId: yield* commandId(input),
  });
});

export const setThreadRuntimeMode: (input: SetThreadRuntimeModeInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.setThreadRuntimeMode",
)(function* (input) {
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "thread.runtime-mode.set",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const setThreadInteractionMode: (input: SetThreadInteractionModeInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.setThreadInteractionMode")(function* (input) {
    const metadata = yield* timestampedCommandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "thread.interaction-mode.set",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

export const startThreadTurn: (input: StartThreadTurnInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.startThreadTurn",
)(function* (input) {
  const {
    messageDispatchSource,
    deferredWorktreeLaunch,
    deferredRootLaunch,
    deferredExistingWorktreeLaunch,
    ...legacy
  } = input;
  const { message, modelSelection, titleSeed, sourceProposedPlan } = legacy;
  const bootstrap = input.bootstrap;
  const worktree = bootstrap?.prepareWorktree;
  const creation = bootstrap?.createThread;
  const workspaceStrategy = (() => {
    if (!creation) return;
    if (worktree) {
      if (!deferredWorktreeLaunch || !worktree.branch || creation.worktreePath) return;
      return {
        type: "worktree" as const,
        baseRef: worktree.baseBranch,
        branch: worktree.branch,
        ...(worktree.startFromOrigin !== undefined
          ? { startFromOrigin: worktree.startFromOrigin }
          : {}),
      };
    }
    if (bootstrap?.runSetupScript) return;
    if (creation.worktreePath) {
      if (!deferredExistingWorktreeLaunch || !creation.branch) return;
      return {
        type: "existing_worktree" as const,
        branch: creation.branch,
        worktreePath: creation.worktreePath,
      };
    }
    if (deferredRootLaunch)
      return { type: "root" as const, ...(creation.branch ? { branch: creation.branch } : {}) };
  })();
  const deferred =
    workspaceStrategy && creation
      ? {
          type: "defer_start" as const,
          createThread: {
            projectId: creation.projectId,
            title: creation.title,
            modelSelection: creation.modelSelection,
            runtimeMode: creation.runtimeMode,
            interactionMode: creation.interactionMode,
            createdAt: creation.createdAt,
          },
          workspaceStrategy,
          runSetupScript: bootstrap?.runSetupScript === true,
        }
      : undefined;
  if (
    messageDispatchSource &&
    (deferred ||
      (!bootstrap &&
        message.attachments.every(
          (attachment): attachment is ChatAttachment => "id" in attachment,
        )))
  ) {
    return yield* dispatch({
      type: "message.dispatch",
      commandId: yield* commandId(input),
      threadId: input.threadId,
      createdBy: "user",
      creationSource: messageDispatchSource,
      ...(input.freshContext ? { freshContext: true } : {}),
      messageId: message.messageId,
      text: message.text,
      attachments: message.attachments,
      ...(modelSelection !== undefined ? { modelSelection } : {}),
      ...(titleSeed !== undefined ? { titleSeed } : {}),
      ...(sourceProposedPlan !== undefined ? { sourcePlanRef: sourceProposedPlan } : {}),
      dispatchMode: deferred ?? { type: "start_immediately" },
    });
  }
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...legacy,
    type: "thread.turn.start",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export type SideChatTurnInput =
  | { readonly type: "confirm"; readonly threadId: ThreadId; readonly messageId: MessageId }
  | {
      readonly type: "send";
      readonly threadId: ThreadId;
      readonly turn: Omit<StartThreadTurnInput, "threadId">;
    };

// A reconnect can change the effective permission mode. Never dispatch again
// to find out whether the server started the original side chat.
const confirmSideChatTurn = Effect.fn("EnvironmentCommands.confirmSideChatTurn")(function* (
  threadId: ThreadId,
  messageId: MessageId,
) {
  // The first question is in the first page, even after later follow-ups.
  const history = yield* request(ORCHESTRATION_WS_METHODS.getRunHistory, { threadId }).pipe(
    Effect.timeoutOption(2_000),
    Effect.orElseSucceed(() => Option.none()),
  );
  return (
    Option.isSome(history) &&
    history.value.runs.some((run) => run.threadId === threadId && run.userMessageId === messageId)
  );
});

export const deliverSideChatTurn = Effect.fn("EnvironmentCommands.deliverSideChatTurn")(function* (
  input: SideChatTurnInput,
) {
  const { threadId } = input;
  if (input.type === "confirm") return yield* confirmSideChatTurn(threadId, input.messageId);

  const supervisor = yield* EnvironmentSupervisor;
  const original = yield* SubscriptionRef.get(supervisor.session);
  if (Option.isNone(original)) return false;
  const result = yield* startThreadTurn({ ...input.turn, threadId }).pipe(
    Effect.timeoutOption(60_000),
    Effect.exit,
  );
  if (Exit.isSuccess(result)) {
    if (Option.isSome(result.value)) return true;
    return yield* confirmSideChatTurn(threadId, input.turn.message.messageId);
  }
  if (!isLostTransportCause(result.cause)) return yield* Effect.failCause(result.cause);
  if (!(yield* waitForReplacement(original.value))) return false;
  return yield* confirmSideChatTurn(threadId, input.turn.message.messageId);
});

// Explicit queueing requires the server capability. Never fall back to an
// immediate send when the caller asked to wait for the active provider.
export const queueThreadMessage: (input: QueueThreadMessageInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.queueThreadMessage",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "message.dispatch",
    createdBy: "user",
    dispatchMode: { type: "queue_after_active" },
    commandId: yield* commandId(input),
  });
});

export const steerThreadMessage: (input: SteerThreadMessageInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.steerThreadMessage",
)(function* ({ targetTurnId, restart, sourceProviderInstanceId, ...input }) {
  return yield* dispatch({
    ...input,
    type: "message.dispatch",
    createdBy: "user",
    dispatchMode: restart
      ? {
          type: "restart_active",
          targetTurnId,
          ...(sourceProviderInstanceId ? { sourceProviderInstanceId } : {}),
        }
      : { type: "steer_active", targetTurnId },
    commandId: yield* commandId(input),
  });
});

export const setThreadModelSelection: (input: SetThreadModelSelectionInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.setThreadModelSelection")(function* (input) {
    return yield* dispatch({
      ...input,
      type: "thread.model-selection.set",
      commandId: yield* commandId(input),
    });
  });

export const moveThreadWorkspace: (input: MoveThreadWorkspaceInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.moveThreadWorkspace",
)(function* (input) {
  const projectId =
    input.projectId ?? (yield* request(WS_METHODS.projectsEnsureScratch, {})).projectId;
  return yield* dispatch({
    ...input,
    projectId,
    type: "thread.workspace.move",
    commandId: yield* commandId(input),
  });
});

export const switchThreadProvider: (input: SwitchThreadProviderInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.switchThreadProvider",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "provider.switch",
    commandId: yield* commandId(input),
  });
});

export const editQueuedRun: (input: EditQueuedRunInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.editQueuedRun",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "queued-run.edit",
    commandId: yield* commandId(input),
  });
});
export const controlQueue: (input: ControlQueueInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.controlQueue",
)(function* (input) {
  if (input.type === "thread.turn.interrupt") return yield* interruptThreadTurn(input);
  return yield* dispatch({ ...input, commandId: yield* commandId(input) });
});
export const reorderQueuedRun: (input: ReorderQueuedRunInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.reorderQueuedRun",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "queued-run.reorder",
    commandId: yield* commandId(input),
  });
});
export const cancelQueuedRun: (input: CancelQueuedRunInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.cancelQueuedRun",
)(function* (input) {
  return yield* dispatch({
    ...input,
    type: "queued-run.cancel",
    commandId: yield* commandId(input),
  });
});

export const interruptRun: (input: InterruptRunInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.interruptRun",
)(function* (input) {
  return yield* dispatch({ ...input, type: "run.interrupt", commandId: yield* commandId(input) });
});

export const interruptThreadTurn: (input: InterruptThreadTurnInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.interruptThreadTurn",
)(function* (input) {
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "thread.turn.interrupt",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const respondToThreadApproval: (input: RespondToThreadApprovalInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.respondToThreadApproval")(function* (input) {
    const metadata = yield* timestampedCommandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "thread.approval.respond",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

export const respondToThreadUserInput: (input: RespondToThreadUserInputInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.respondToThreadUserInput")(function* (input) {
    const metadata = yield* timestampedCommandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "thread.user-input.respond",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

export const revertThreadCheckpoint: (input: RevertThreadCheckpointInput) => CommandEffect =
  Effect.fn("EnvironmentCommands.revertThreadCheckpoint")(function* (input) {
    const metadata = yield* timestampedCommandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "thread.checkpoint.revert",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

export const stopThreadSession: (input: StopThreadSessionInput) => CommandEffect = Effect.fn(
  "EnvironmentCommands.stopThreadSession",
)(function* (input) {
  const metadata = yield* timestampedCommandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "thread.session.stop",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});
