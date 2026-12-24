import { canCompactBeforeSend } from "@notcodex/shared/claudeCompaction";
import { canCloseThread, closeState } from "../../orchestration-v2/PendingThreadClose.ts";
import { peerSource } from "../../peer/FollowUp.ts";
import {
  finishedSteerTarget,
  followUpSource,
  stillDelegated,
} from "../../orchestration-v2/DelegatedFollowUp.ts";
import { allowedModes } from "../../orchestration-v2/DelegationCatalog.ts";
import { makeManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import {
  makeWorkspaceActivity,
  resolveWorkspaceDirectory,
  workspaceIsMissing,
} from "../../orchestration-v2/WorkspaceActivity.ts";
import { makeShellChangeLog } from "../../orchestration-v2/ShellChangeLog.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { checkAutoSettlement } from "../../orchestration-v2/ThreadSettlementPolicy.ts";
import type {
  ModelSelection,
  OrchestrationClientOrigin,
  ThreadSettlementSettings,
  OrchestrationEvent,
  OrchestrationReadModel,
  ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ThreadId,
} from "@notcodex/contracts";
import { OrchestrationCommand } from "@notcodex/contracts";
import { modelSelectionsEqual } from "@notcodex/shared/model";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../../config.ts";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  metricAttributes,
  orchestrationCommandAckDuration,
  orchestrationCommandsTotal,
  orchestrationCommandDuration,
} from "../../observability/Metrics.ts";
import { startEventLog } from "../../orchestration-v2/EventLog.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import {
  OrchestrationCommandIdConflictError,
  OrchestrationCommandInvariantError,
  OrchestrationCommandPreviouslyRejectedError,
  type OrchestrationDispatchError,
  type OrchestrationProjectorDecodeError,
} from "../Errors.ts";
import { decideOrchestrationCommand } from "../decider.ts";
import { createEmptyReadModel, projectEvent } from "../projector.ts";
import {
  makeProviderCaller,
  type ProviderCaller,
  type WorktreeHandoff,
} from "../../orchestration-v2/WorktreeHandoff.ts";
import { makeEventSink } from "../../orchestration-v2/EventSink.ts";
import * as WorkspaceIdentity from "../workspaceIdentity.ts";
import { OrchestrationProjectionPipeline } from "../Services/ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
  type CommandDispatchResult,
} from "../Services/OrchestrationEngine.ts";

function sameWorkspaceStrategy(
  original: ThreadLaunchWorkspaceStrategy,
  requested: ThreadLaunchWorkspaceStrategy,
) {
  if (original.branch !== requested.branch) return false;
  if (original.type === "root") return requested.type === "root";
  if (original.type === "existing_worktree")
    return (
      requested.type === "existing_worktree" && original.worktreePath === requested.worktreePath
    );
  return (
    requested.type === "worktree" &&
    original.baseRef === requested.baseRef &&
    !!original.startFromOrigin === !!requested.startFromOrigin
  );
}

const isOrchestrationCommandPreviouslyRejectedError = Schema.is(
  OrchestrationCommandPreviouslyRejectedError,
);
const isOrchestrationCommandIdConflictError = Schema.is(OrchestrationCommandIdConflictError);
const isOrchestrationCommandInvariantError = Schema.is(OrchestrationCommandInvariantError);

interface CommandEnvelope {
  parentTaskStop: ThreadId | undefined;
  taskAnswer: NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["taskAnswer"];
  peerAnswer: NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["peerAnswer"];
  peerStart: NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["peerStart"];
  taskNotice: NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["taskNotice"];
  taskCancellation: NonNullable<
    Parameters<OrchestrationEngineShape["dispatch"]>[1]
  >["taskCancellation"];
  delegation: NonNullable<Parameters<OrchestrationEngineShape["dispatch"]>[1]>["delegation"];
  automaticSettlement: Effect.Effect<ThreadSettlementSettings | undefined> | undefined;
  worktreeHandoff: WorktreeHandoff | undefined;
  pullRequestCaller: ProviderCaller | undefined;
  organizationCaller: ProviderCaller | undefined;
  afterRun: "settle" | "archive" | undefined;
  origin: OrchestrationClientOrigin | undefined;
  command: OrchestrationCommand;
  result: Deferred.Deferred<CommandDispatchResult, OrchestrationDispatchError>;
  startedAtMs: number;
}

function commandToAggregateRef(command: OrchestrationCommand): {
  readonly aggregateKind: "project" | "thread";
  readonly aggregateId: ProjectId | ThreadId;
} {
  switch (command.type) {
    case "project.workspace.repair":
    case "project.create":
    case "project.meta.update":
    case "project.delete":
      return {
        aggregateKind: "project",
        aggregateId: command.projectId,
      };
    default:
      return {
        aggregateKind: "thread",
        aggregateId: command.threadId,
      };
  }
}

const makeOrchestrationEngine = Effect.gen(function* () {
  const sink = yield* makeEventSink;
  const sql = yield* SqlClient.SqlClient;
  const workspaceActivity = makeWorkspaceActivity();
  const eventStore = yield* OrchestrationEventStore;
  const commandReceiptRepository = yield* OrchestrationCommandReceiptRepository;
  const projectionPipeline = yield* OrchestrationProjectionPipeline;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const providerCaller = yield* makeProviderCaller;
  const crypto = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const { worktreesDir } = yield* ServerConfig;
  const workspaceIdentity = yield* WorkspaceIdentity.make;
  const managedFolders = yield* makeManagedProjectFolders;

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
  let commandReadModel = createEmptyReadModel(yield* nowIso);

  const commandQueue = yield* Queue.unbounded<CommandEnvelope>();
  const shellChanges = makeShellChangeLog();
  const eventPubSub = yield* PubSub.unbounded<OrchestrationEvent>();

  const projectEventsOntoReadModel = (
    baseReadModel: OrchestrationReadModel,
    events: ReadonlyArray<OrchestrationEvent>,
  ): Effect.Effect<OrchestrationReadModel, OrchestrationProjectorDecodeError, never> =>
    Effect.gen(function* () {
      let nextReadModel = baseReadModel;
      for (const event of events) {
        nextReadModel = yield* projectEvent(nextReadModel, event);
      }
      return nextReadModel;
    });

  const replayCommand = Effect.fn("OrchestrationEngine.replayCommand")(function* (
    command: OrchestrationCommand,
    handoff?: WorktreeHandoff,
  ) {
    const aggregateRef = commandToAggregateRef(command);
    const existingReceipt = yield* commandReceiptRepository.getByCommandId({
      commandId: command.commandId,
    });
    if (Option.isSome(existingReceipt)) {
      // A receipt only proves this exact command was handled. Replaying it
      // for a command aimed at another aggregate would report success for
      // work that never happened.
      if (
        existingReceipt.value.aggregateKind !== aggregateRef.aggregateKind ||
        existingReceipt.value.aggregateId !== aggregateRef.aggregateId ||
        (existingReceipt.value.commandType !== "legacy" &&
          existingReceipt.value.commandType !== command.type)
      ) {
        return yield* new OrchestrationCommandIdConflictError({
          commandId: command.commandId,
          receiptCommandType: existingReceipt.value.commandType,
          commandType: command.type,
          receiptAggregateKind: existingReceipt.value.aggregateKind,
          receiptAggregateId: existingReceipt.value.aggregateId,
          commandAggregateKind: aggregateRef.aggregateKind,
          commandAggregateId: aggregateRef.aggregateId,
        });
      }
      if (existingReceipt.value.status === "accepted") {
        const originalEvent = () =>
          Stream.runHead(eventStore.readFromSequence(existingReceipt.value.resultSequence - 1, 1));
        if (command.type === "thread.turn.start") {
          const original = yield* originalEvent();
          const payload =
            Option.isSome(original) && original.value.type === "thread.turn-start-requested"
              ? original.value.payload
              : undefined;
          if (!!payload?.freshContext !== !!command.freshContext)
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: command.type,
              commandType: command.type,
              receiptAggregateKind: "message",
              receiptAggregateId: payload?.messageId ?? "unknown",
              commandAggregateKind: "message",
              commandAggregateId: command.message.messageId,
            });
        }
        if (command.type === "message.dispatch") {
          const original = yield* originalEvent();
          const request =
            Option.isSome(original) &&
            original.value.type === "thread.turn-start-requested" &&
            original.value.commandId === command.commandId
              ? original.value.payload
              : undefined;
          const steering = request?.steerWhenReadyRunId
            ? {
                steerTargetRunId: request.steerWhenReadyRunId,
                messageId: request.messageId,
                turnId: null,
              }
            : request?.queuedFrom?.type === "steer_active"
              ? { ...request.queuedFrom, messageId: request.messageId }
              : Option.isSome(original) &&
                  original.value.type === "thread.message-sent" &&
                  original.value.commandId === command.commandId &&
                  original.value.payload.steerTargetRunId
                ? original.value.payload
                : undefined;
          const steerSelection =
            request?.modelSelection ??
            (Option.isSome(original) && original.value.type === "thread.message-sent"
              ? original.value.payload.steerModelSelection
              : undefined);
          const restarted =
            Option.isSome(original) &&
            original.value.type === "thread.message-sent" &&
            original.value.commandId === command.commandId &&
            original.value.payload.restart
              ? original.value.payload
              : undefined;
          const messageId = request?.messageId ?? steering?.messageId ?? restarted?.messageId;
          const mode =
            request?.queuedFrom?.type ??
            (restarted
              ? "restart_active"
              : steering
                ? "steer_active"
                : request?.deferredLaunch && !request.deferredLaunch.continueFrom
                  ? "defer_start"
                  : request?.queueAfterActive
                    ? "queue_after_active"
                    : "start_immediately");
          const requested = command.dispatchMode;
          if (
            request?.compactBeforeSend !== command.compactBeforeSend ||
            !!request?.freshContext !== !!command.freshContext ||
            messageId !== command.messageId ||
            (requested.type === "restart_active" &&
              ((command.modelSelection && restarted?.restart?.modelSelection
                ? !modelSelectionsEqual(command.modelSelection, restarted.restart.modelSelection)
                : command.modelSelection !== restarted?.restart?.modelSelection) ||
                ("targetTurnId" in requested &&
                  requested.sourceProviderInstanceId !==
                    restarted?.restart?.sourceProviderInstanceId) ||
                ("targetRunId" in requested
                  ? requested.targetRunId !== restarted?.restart?.targetRunId
                  : requested.targetTurnId !== restarted?.restart?.turnId))) ||
            (requested.type === "steer_active" &&
              steerSelection &&
              command.modelSelection &&
              !modelSelectionsEqual(command.modelSelection, steerSelection)) ||
            (requested.type === "steer_active" &&
              ("targetRunId" in requested
                ? requested.targetRunId !== steering?.steerTargetRunId
                : requested.targetTurnId !== steering?.turnId)) ||
            mode !== requested.type ||
            (requested.type === "defer_start" &&
              (request?.deferredLaunch?.projectId !== requested.createThread.projectId ||
                !sameWorkspaceStrategy(
                  request.deferredLaunch.workspaceStrategy,
                  requested.workspaceStrategy,
                ) ||
                request.deferredLaunch.runSetupScript !== requested.runSetupScript))
          ) {
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: mode,
              commandType: command.dispatchMode.type,
              receiptAggregateKind: "message",
              receiptAggregateId: messageId ?? "unknown",
              commandAggregateKind: "message",
              commandAggregateId: command.messageId,
            });
          }
        }
        if (command.type === "project.workspace.repair") {
          const original = yield* originalEvent();
          const repair =
            Option.isSome(original) &&
            original.value.type === "project.meta-updated" &&
            original.value.commandId === command.commandId
              ? original.value.payload.workspaceRepair
              : undefined;
          if (
            !repair ||
            repair.workspaceRoot !== command.workspaceRoot ||
            repair.expectedMissingWorkspaceRoot !== command.expectedMissingWorkspaceRoot
          )
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: command.type,
              commandType: command.type,
              receiptAggregateKind: "workspace",
              receiptAggregateId: repair?.workspaceRoot ?? "unknown",
              commandAggregateKind: "workspace",
              commandAggregateId: command.workspaceRoot,
            });
        }
        if (command.type === "thread.side-chat.create") {
          const original = yield* originalEvent();
          const parent =
            Option.isSome(original) &&
            original.value.type === "thread.created" &&
            original.value.commandId === command.commandId
              ? original.value.payload.sideChatOf?.threadId
              : undefined;
          if (parent !== command.sourceThreadId)
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: command.type,
              commandType: command.type,
              receiptAggregateKind: "thread",
              receiptAggregateId: parent ?? "unknown",
              commandAggregateKind: "thread",
              commandAggregateId: command.sourceThreadId,
            });
        }
        if (command.type === "thread.fork" || command.type === "thread.merge_back") {
          const original = yield* originalEvent();
          const source =
            Option.isSome(original) && original.value.commandId === command.commandId
              ? original.value.type === "thread.created" && command.type === "thread.fork"
                ? original.value.payload.forkedFrom
                : original.value.type === "thread.activity-appended" &&
                    command.type === "thread.merge_back"
                  ? original.value.payload.mergeBack
                  : undefined
              : undefined;
          if (source?.threadId !== command.sourceThreadId || source.turnId !== command.sourceTurnId)
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: command.type,
              commandType: command.type,
              receiptAggregateKind: "fork",
              receiptAggregateId: source?.turnId ?? "unknown",
              commandAggregateKind: "fork",
              commandAggregateId: command.sourceTurnId,
            });
        }
        let worktreeContinuation: boolean | undefined;
        if (command.type === "thread.workspace.move") {
          const original = yield* originalEvent();
          let metadata = Option.getOrUndefined(original);
          if (handoff) {
            worktreeContinuation = false;
            if (
              metadata?.type === "thread.turn-start-requested" &&
              metadata.payload.worktreeHandoffTurnId === handoff.turnId &&
              metadata.payload.messageId === handoff.messageId
            ) {
              // Between the move and the start are at most the two lifecycle
              // resets and the resume notice. Keep replay bounded to this commit.
              const batch = yield* Stream.runCollect(
                eventStore.readFromSequence(Math.max(0, metadata.sequence - 5), 5),
              );
              const message = batch.find(
                (e) => e.commandId === command.commandId && e.type === "thread.message-sent",
              );
              metadata = batch.find(
                (e) => e.commandId === command.commandId && e.type === "thread.meta-updated",
              );
              worktreeContinuation =
                message?.type === "thread.message-sent" &&
                message.payload.messageId === handoff.messageId;
              if (!worktreeContinuation) metadata = undefined;
            }
          }
          const move =
            metadata?.type === "thread.meta-updated" &&
            metadata.commandId === command.commandId &&
            (!handoff || metadata.payload.branch === handoff.branch)
              ? metadata.payload.workspaceMove
              : undefined;
          if (
            !move ||
            move.projectId !== command.projectId ||
            move.expectedProjectId !== command.expectedProjectId ||
            move.expectedWorktreePath !== command.expectedWorktreePath ||
            move.worktreePath !== command.worktreePath
          )
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: command.type,
              commandType: command.type,
              receiptAggregateKind: "workspace",
              receiptAggregateId: move?.worktreePath ?? move?.projectId ?? "unknown",
              commandAggregateKind: "workspace",
              commandAggregateId: command.worktreePath ?? command.projectId,
            });
        }
        if (command.type === "provider.switch" || command.type === "thread.model-selection.set") {
          const original = yield* originalEvent();
          const selection =
            Option.isSome(original) &&
            original.value.type === "thread.meta-updated" &&
            original.value.commandId === command.commandId &&
            (original.value.payload.providerSwitch === true) ===
              (command.type === "provider.switch")
              ? original.value.payload.modelSelection
              : undefined;
          if (!selection || !modelSelectionsEqual(selection, command.modelSelection)) {
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "provider selection",
              receiptAggregateId: selection?.instanceId ?? "unknown",
              commandAggregateKind: "provider selection",
              commandAggregateId: command.modelSelection.instanceId,
              receiptCommandType: command.type,
              commandType: command.type,
            });
          }
        }
        if (command.type === "queued-message.promote-to-steer") {
          const original = yield* originalEvent();
          const previous =
            Option.isSome(original) &&
            original.value.type === "thread.message-sent" &&
            original.value.commandId === command.commandId
              ? original.value.payload
              : undefined;
          if (
            previous?.promotedRunId !== command.queuedRunId ||
            !!previous.unattendedPromotion !== !!command.unattended ||
            ("targetRunId" in command
              ? command.targetRunId !== previous.steerTargetRunId
              : command.targetTurnId !== previous.turnId)
          )
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptCommandType: existingReceipt.value.commandType,
              commandType: command.type,
              receiptAggregateKind: "run",
              receiptAggregateId: previous?.promotedRunId ?? "unknown",
              commandAggregateKind: "run",
              commandAggregateId: command.queuedRunId,
            });
        }
        if (command.type === "queued-run.edit") {
          const original = yield* originalEvent();
          const edit =
            Option.isSome(original) &&
            original.value.type === "thread.message-sent" &&
            original.value.commandId === command.commandId
              ? original.value.payload
              : undefined;
          const originalSelection = edit?.editedQueuedModelSelection;
          const matchesSelection =
            command.modelSelection && originalSelection
              ? modelSelectionsEqual(originalSelection, command.modelSelection)
              : command.modelSelection === originalSelection;
          if (
            edit?.editedQueuedRunId !== command.runId ||
            edit.text !== command.text ||
            edit.editedQueuedAttachmentsHash !== command.attachmentClaims?.sourceHash ||
            (edit.attachments !== undefined) !== (command.attachments !== undefined) ||
            !matchesSelection
          ) {
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "queue edit",
              receiptAggregateId: edit?.editedQueuedRunId ?? "unknown",
              commandAggregateKind: "queue edit",
              commandAggregateId: command.runId,
            });
          }
        }
        if (command.type === "prepared-run.retry" || command.type === "run.resume") {
          const original = yield* originalEvent();
          const retried =
            Option.isSome(original) &&
            original.value.type === "thread.turn-start-requested" &&
            original.value.commandId === command.commandId
              ? command.type === "run.resume"
                ? command.native === original.value.payload.nativeContinuation
                  ? original.value.payload.manualContinuationOfRunId
                  : undefined
                : original.value.payload.preparationRetry
                  ? original.value.payload.releasedRunId
                  : undefined
              : undefined;
          if (retried !== command.runId)
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "prepared run",
              receiptAggregateId: retried ?? "unknown",
              commandAggregateKind: "prepared run",
              commandAggregateId: command.runId,
            });
        }
        if (command.type === "queued-run.start" || command.type === "queue.resume") {
          const original = yield* originalEvent();
          const release =
            Option.isSome(original) &&
            original.value.type === "thread.meta-updated" &&
            original.value.commandId === command.commandId
              ? original.value.payload.queueRelease
              : undefined;
          const selected = command.type === "queued-run.start" ? command.runId : undefined;
          if (!release || release.runId !== selected)
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "queue release",
              receiptAggregateId: release?.runId ?? "queue",
              commandAggregateKind: "queue release",
              commandAggregateId: selected ?? "queue",
            });
        }
        if (command.type === "queued-run.reorder") {
          const original = yield* originalEvent();
          const move =
            Option.isSome(original) &&
            original.value.type === "thread.meta-updated" &&
            original.value.commandId === command.commandId
              ? original.value.payload.queueMove
              : undefined;
          if (move?.runId !== command.runId || move.beforeRunId !== command.beforeRunId) {
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "queue move",
              receiptAggregateId: move
                ? `${move.runId} before ${move.beforeRunId ?? "end"}`
                : "unknown",
              commandAggregateKind: "queue move",
              commandAggregateId: `${command.runId} before ${command.beforeRunId ?? "end"}`,
            });
          }
        }
        if (
          command.type === "run.interrupt" ||
          command.type === "thread.turn.interrupt" ||
          command.type === "queued-run.cancel"
        ) {
          const original = yield* originalEvent();
          const previous =
            Option.isSome(original) &&
            original.value.type === "thread.turn-interrupt-requested" &&
            original.value.commandId === command.commandId
              ? original.value.payload
              : undefined;
          const previousRunId = previous?.runId;
          const target = command.type === "thread.turn.interrupt" ? command.turnId : command.runId;
          if (
            !previous ||
            (command.type === "thread.turn.interrupt" ? previous.turnId : previousRunId) !==
              target ||
            (command.type !== "queued-run.cancel" && !!previous.holdQueue !== !!command.holdQueue)
          ) {
            return yield* new OrchestrationCommandIdConflictError({
              commandId: command.commandId,
              receiptAggregateKind: "run",
              receiptAggregateId: previousRunId ?? previous?.turnId ?? "unknown",
              commandAggregateKind: "run",
              commandAggregateId: target ?? "session",
            });
          }
        }
        return {
          sequence: existingReceipt.value.resultSequence,
          replayed: true as const,
          ...(worktreeContinuation === undefined ? {} : { worktreeContinuation }),
        };
      }
      return yield* new OrchestrationCommandPreviouslyRejectedError({
        commandId: command.commandId,
        detail: existingReceipt.value.error ?? "Previously rejected.",
      });
    }

    return undefined;
  });

  const processEnvelope = (envelope: CommandEnvelope): Effect.Effect<void> => {
    const dispatchStartSequence = commandReadModel.snapshotSequence;
    let processingStartedAtMs = 0;
    const aggregateRef = commandToAggregateRef(envelope.command);
    const baseMetricAttributes = {
      commandType: envelope.command.type,
      aggregateKind: aggregateRef.aggregateKind,
    } as const;
    const reconcileReadModelAfterDispatchFailure = Effect.gen(function* () {
      const persistedEvents = yield* Stream.runCollect(
        eventStore.readFromSequence(dispatchStartSequence),
      ).pipe(Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)));
      if (persistedEvents.length === 0) {
        return;
      }

      commandReadModel = yield* projectEventsOntoReadModel(commandReadModel, persistedEvents);

      shellChanges.record(persistedEvents);
      for (const persistedEvent of persistedEvents) {
        yield* PubSub.publish(eventPubSub, persistedEvent);
      }
    });

    return Effect.exit(
      Effect.gen(function* () {
        processingStartedAtMs = yield* Clock.currentTimeMillis;
        yield* Effect.annotateCurrentSpan({
          "orchestration.command_id": envelope.command.commandId,
          "orchestration.command_type": envelope.command.type,
          "orchestration.aggregate_kind": aggregateRef.aggregateKind,
          "orchestration.aggregate_id": aggregateRef.aggregateId,
        });

        // Resolve a delegated steer under the command lock. A replacement
        // attempt or a new owner must never inherit this instruction.
        const original = envelope.command;
        const peerFollow = envelope.peerStart?.followUp;
        const targetTurn = peerFollow?.live?.turnId ?? envelope.delegation?.followUpTurn;
        const previousRun = peerFollow?.previousRunId ?? envelope.delegation?.followUpTo;
        const reroute =
          original.type === "message.dispatch" &&
          original.dispatchMode.type === "steer_active" &&
          "targetRunId" in original.dispatchMode &&
          targetTurn &&
          previousRun &&
          original.dispatchMode.targetRunId === previousRun &&
          !commandReadModel.threads.find((t) => t.id === original.threadId)?.session
            ?.activeTurnId &&
          (yield* finishedSteerTarget(sql, original.threadId, previousRun, targetTurn).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestrationCommandInvariantError({
                  commandType: original.type,
                  detail: "Could not verify the completed child turn.",
                  cause,
                }),
            ),
          ));
        const requested = reroute
          ? { ...original, dispatchMode: { type: "start_immediately" as const } }
          : original;
        // A fresh turn never attaches to an active provider session. Normalize
        // before checking receipts so a retry observes the same queue intent.
        const effective =
          requested.type === "message.dispatch" &&
          requested.freshContext &&
          (requested.dispatchMode.type === "steer_active" ||
            requested.dispatchMode.type === "restart_active")
            ? { ...requested, dispatchMode: { type: "queue_after_active" as const } }
            : requested;
        if (
          effective.type === "message.dispatch" &&
          (effective.creationSource === "delegation" ||
            effective.creationSource === "delegated_completion" ||
            effective.createdBy === "agent") &&
          !envelope.peerStart &&
          !envelope.delegation &&
          !envelope.taskNotice
        )
          return yield* new OrchestrationCommandInvariantError({
            commandType: effective.type,
            detail: "Delegated messages require a provider caller.",
          });
        const replay = yield* replayCommand(effective, envelope.worktreeHandoff);
        if (replay) return replay;

        const canonicalCommand = yield* workspaceIdentity.canonicalizeCommand(effective);

        if (
          canonicalCommand.type === "project.workspace.repair" ||
          canonicalCommand.type === "project.create" ||
          (canonicalCommand.type === "project.meta.update" &&
            canonicalCommand.workspaceRoot !== undefined)
        ) {
          commandReadModel =
            yield* workspaceIdentity.canonicalizeReadModelRequired(commandReadModel);
        }

        if (
          canonicalCommand.type === "thread.settle" ||
          canonicalCommand.type === "thread.snooze"
        ) {
          const wait = projectionSnapshotQuery.getBackgroundWait?.(canonicalCommand.threadId);
          if (wait === "input" || (wait && canonicalCommand.type === "thread.settle")) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: canonicalCommand.type,
              detail:
                wait === "input"
                  ? "Background work needs your input."
                  : "Wait for background work to finish before settling this thread.",
            });
          }
        }
        const control =
          canonicalCommand.type === "thread.workspace.move" ||
          canonicalCommand.type === "thread.merge_back" ||
          (canonicalCommand.type === "thread.archive" && envelope.afterRun !== undefined) ||
          canonicalCommand.type === "thread.settle" ||
          canonicalCommand.type === "thread.snooze" ||
          (canonicalCommand.type === "message.dispatch" &&
            (canonicalCommand.compactBeforeSend !== undefined ||
              canonicalCommand.dispatchMode.type === "restart_active" ||
              canonicalCommand.dispatchMode.type === "steer_active" ||
              (canonicalCommand.dispatchMode.type === "start_immediately" &&
                commandReadModel.threads.some(
                  (thread) =>
                    thread.id === canonicalCommand.threadId &&
                    thread.session?.status === "running" &&
                    thread.session.providerName === "codex",
                ))))
            ? yield* sink.threadControl(canonicalCommand.threadId)
            : undefined;
        if (canonicalCommand.type === "message.dispatch" && canonicalCommand.compactBeforeSend) {
          const thread = commandReadModel.threads.find((t) => t.id === canonicalCommand.threadId);
          if (
            canonicalCommand.dispatchMode.type !== "queue_after_active" ||
            canonicalCommand.createdBy !== "user" ||
            !["mobile", "web"].includes(canonicalCommand.creationSource) ||
            canonicalCommand.freshContext ||
            canonicalCommand.sourcePlanRef ||
            (!canonicalCommand.text.trim() && !canonicalCommand.attachments.length) ||
            !thread ||
            !canCompactBeforeSend(
              thread,
              canonicalCommand.modelSelection,
              canonicalCommand.compactBeforeSend,
              canonicalCommand.text,
            ) ||
            !control ||
            control.hasActiveRun ||
            control.hasWaitingRun ||
            control.hasQueuedRun ||
            control.hasOpenRequest ||
            projectionSnapshotQuery.hasBackgroundWork?.(thread.id) ||
            projectionSnapshotQuery.getBackgroundWait?.(thread.id)
          )
            return yield* new OrchestrationCommandInvariantError({
              commandType: canonicalCommand.type,
              detail: "Cannot compact before sending. Check the Claude session and pending work.",
            });
        }
        if (envelope.afterRun) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The thread changed after the agent requested closure.",
          });
          if (
            (canonicalCommand.type !== "thread.archive" &&
              canonicalCommand.type !== "thread.settle") ||
            canonicalCommand.type !== `thread.${envelope.afterRun}` ||
            !control ||
            control.hasActiveRun ||
            control.hasWaitingRun ||
            control.hasOpenRequest ||
            control.hasQueuedRun
          )
            return yield* changed;
          const { threadId, commandId } = canonicalCommand;
          if (
            !(yield* canCloseThread(projectionSnapshotQuery, threadId).pipe(
              Effect.mapError(() => changed),
            )) ||
            (yield* closeState(sql, { threadId, commandId, action: envelope.afterRun }).pipe(
              Effect.mapError(() => changed),
            )) !== "ready"
          )
            return yield* changed;
        }
        let autoSettlementAt: string | undefined;
        if (canonicalCommand.type === "thread.settle" && envelope.automaticSettlement) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The thread or its settings changed before automatic settlement.",
          });
          if (
            !control ||
            control.hasQueuedRun ||
            control.hasWaitingRun ||
            control.hasActiveRun ||
            control.hasOpenRequest
          )
            return yield* changed;
          const current = yield* projectionSnapshotQuery
            .getThreadShellById(canonicalCommand.threadId)
            .pipe(Effect.mapError(() => changed));
          const settings = yield* envelope.automaticSettlement;
          if (!settings || Option.isNone(current)) return yield* changed;
          const at = yield* checkAutoSettlement(
            sql,
            current.value,
            settings,
            yield* Clock.currentTimeMillis,
          );
          if (!at) return yield* changed;
          autoSettlementAt = at;
        }
        const workspace =
          canonicalCommand.type === "message.dispatch" &&
          canonicalCommand.dispatchMode.type === "defer_start"
            ? canonicalCommand.dispatchMode.workspaceStrategy
            : undefined;
        let movePath: string | undefined;
        if (
          canonicalCommand.type === "thread.workspace.move" ||
          canonicalCommand.type === "project.workspace.repair"
        ) {
          const command = canonicalCommand;
          const reject = (detail: string) =>
            new OrchestrationCommandInvariantError({ commandType: command.type, detail });
          const project = commandReadModel.projects.find(
            (p) => p.id === command.projectId && p.deletedAt === null,
          );
          if (!project) return yield* reject("The destination project is unavailable.");
          const selected =
            command.type === "project.workspace.repair"
              ? command.workspaceRoot
              : (command.worktreePath ?? project.workspaceRoot);
          if (!path.isAbsolute(selected))
            return yield* reject("Enter an absolute folder on this environment.");
          movePath = yield* resolveWorkspaceDirectory(fs, selected);
          if (!movePath) return yield* reject("The destination folder is unavailable.");
          if (command.type === "thread.workspace.move") {
            const shell = yield* projectionSnapshotQuery
              .getThreadShellById(command.threadId)
              .pipe(
                Effect.mapError(() => reject("Could not verify the thread's background work.")),
              );
            if (Option.isSome(shell) && shell.value.backgroundLiveness)
              return yield* reject("Stop background work before changing workspace.");
          }
        }
        if (
          canonicalCommand.type === "thread.archive" ||
          canonicalCommand.type === "thread.settle" ||
          canonicalCommand.type === "thread.workspace.move"
        ) {
          const unavailable = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "Wait for delegated tasks to finish or cancel them first.",
          });
          const [busy] = yield* sql`SELECT 1 FROM orchestration_events e
            JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id AND r.thread_id=e.stream_id
            JOIN projection_threads t ON t.thread_id=e.stream_id AND t.deleted_at IS NULL
            WHERE e.event_type='thread.turn-start-requested' AND json_valid(e.metadata_json)
              AND e.command_id GLOB 'delegate-*' AND ${stillDelegated(sql)}
              AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${canonicalCommand.threadId}
              AND r.status IN ('preparing','queued','starting','running','waiting')
            LIMIT 1`.pipe(Effect.mapError(() => unavailable));
          if (busy) return yield* unavailable;
        }
        const sideChatControls =
          canonicalCommand.type === "thread.archive"
            ? new Map(
                yield* Effect.forEach(
                  commandReadModel.threads.filter(
                    (thread) =>
                      thread.sideChatOf?.threadId === canonicalCommand.threadId &&
                      thread.archivedAt === null &&
                      thread.deletedAt === null,
                  ),
                  (thread) =>
                    sink
                      .threadControl(thread.id)
                      .pipe(Effect.map((control) => [thread.id, control] as const)),
                ),
              )
            : undefined;
        // The command queue serializes the source snapshot with rollback and
        // deletion. Resolve it before reserving any managed folder.
        const source =
          canonicalCommand.type === "thread.fork" ||
          canonicalCommand.type === "thread.side-chat.create"
            ? yield* sink.forkHistory(
                canonicalCommand.sourceThreadId,
                canonicalCommand.type === "thread.fork" ? canonicalCommand.sourceTurnId : null,
              )
            : undefined;
        if (
          (canonicalCommand.type === "thread.fork" ||
            canonicalCommand.type === "thread.side-chat.create") &&
          !source
        )
          return yield* new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "Choose a finished turn that is still in the source thread.",
          });
        let peerStart = envelope.peerStart;
        if (reroute && peerStart && peerFollow) {
          const { live: _live, ...separate } = peerFollow;
          peerStart = { ...peerStart, followUp: { ...separate, delivery: "started" } };
        }
        if (peerStart) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The linked task no longer matches the project grant or original thread.",
          });
          if (
            canonicalCommand.type !== "message.dispatch" ||
            canonicalCommand.createdBy !== "agent" ||
            canonicalCommand.creationSource !== "delegation" ||
            !commandReadModel.projects.some(
              (p) =>
                p.id === peerStart.projectId && p.workspaceRoot === peerStart.root && !p.deletedAt,
            )
          )
            return yield* changed;
          const mode = canonicalCommand.dispatchMode;
          const follow = peerStart.followUp;
          if (!follow) {
            if (
              mode.type !== "defer_start" ||
              mode.runSetupScript ||
              mode.createThread?.projectId !== peerStart.projectId ||
              mode.createThread.runtimeMode !== peerStart.runtimeMode
            )
              return yield* changed;
          } else {
            const id = canonicalCommand.threadId;
            const child = commandReadModel.threads.find((t) => t.id === id);
            const previous = yield* peerSource(
              sql,
              peerStart.clientId,
              id,
              follow.sourceTaskId,
            ).pipe(Effect.mapError(() => changed));
            const target = follow.live
              ? yield* peerSource(sql, peerStart.clientId, id, follow.sourceTaskId, true).pipe(
                  Effect.mapError(() => changed),
                )
              : previous;
            const state = control ?? (yield* sink.threadControl(id));
            const idle = mode.type === "start_immediately";
            const modes = allowedModes(peerStart.runtimeMode, follow.senderMode);
            if (
              !child ||
              child.deletedAt ||
              child.archivedAt ||
              child.projectId !== peerStart.projectId ||
              child.runtimeMode !== peerStart.runtimeMode ||
              !modes.includes(child.runtimeMode) ||
              !previous ||
              previous.runId !== follow.previousRunId ||
              !target ||
              target.instance !== child.modelSelection.instanceId ||
              canonicalCommand.messageId !== follow.messageId ||
              Boolean(previous.busy) === idle ||
              !state ||
              state.hasOpenRequest ||
              state.hasMaintenanceTurn ||
              projectionSnapshotQuery.getBackgroundWait?.(id) ||
              (child.session &&
                (!modes.includes(child.session.runtimeMode) ||
                  child.session.providerInstanceId !== target.instance)) ||
              (idle &&
                (state.hasActiveRun ||
                  state.hasQueuedRun ||
                  state.hasWaitingRun ||
                  child.session?.activeTurnId ||
                  child.session?.status === "running" ||
                  child.session?.status === "starting")) ||
              (follow.live
                ? (mode.type !== "restart_active" && mode.type !== "steer_active") ||
                  !("targetRunId" in mode) ||
                  mode.targetRunId !== target.runId ||
                  follow.live.runId !== target.runId ||
                  follow.live.turnId !== target.turnId ||
                  follow.live.taskId !== target.taskId ||
                  !state.hasActiveRun ||
                  child.session?.activeTurnId !== target.turnId ||
                  child.session.status !== "running"
                : !idle && mode.type !== "queue_after_active")
            )
              return yield* changed;
          }
        }
        const notice = envelope.taskNotice;
        if (notice) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The delegated task notification is no longer current.",
          });
          if (
            canonicalCommand.type !== "message.dispatch" ||
            canonicalCommand.createdBy !== "agent" ||
            canonicalCommand.creationSource !== "delegated_completion" ||
            (canonicalCommand.dispatchMode.type !== "steer_active" &&
              canonicalCommand.dispatchMode.type !== "start_immediately")
          )
            return yield* changed;
          const thread = commandReadModel.threads.find((t) => t.id === canonicalCommand.threadId);
          const state = yield* sink.threadControl(canonicalCommand.threadId);
          if (
            !thread ||
            thread.archivedAt ||
            thread.deletedAt ||
            thread.interactionMode === "plan" ||
            thread.modelSelection.instanceId !== notice.providerInstanceId ||
            thread.session?.providerInstanceId !== notice.providerInstanceId ||
            !state ||
            state.hasMaintenanceTurn ||
            state.hasOpenRequest ||
            state.hasQueuedRun ||
            state.hasWaitingRun ||
            (canonicalCommand.dispatchMode.type === "start_immediately"
              ? state.hasActiveRun || thread.session.status !== "ready"
              : !state.hasActiveRun || thread.session.status !== "running")
          )
            return yield* changed;
        }
        const delegation = envelope.delegation;
        const cancelTask = envelope.taskCancellation;
        const stopOwner = cancelTask?.parentThreadId ?? envelope.parentTaskStop;
        if (stopOwner) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The task is no longer owned by this parent.",
          });
          if (
            canonicalCommand.type !== "run.interrupt" &&
            canonicalCommand.type !== "queued-run.cancel"
          )
            return yield* changed;
          const [owned] = yield* sql`SELECT 1 FROM orchestration_events e
              WHERE e.event_id=${canonicalCommand.runId} AND ${stillDelegated(sql)} AND e.stream_id=${canonicalCommand.threadId}
                AND e.event_type='thread.turn-start-requested'
                AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${stopOwner}
                ${cancelTask ? sql`AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=${cancelTask.instanceId}` : sql``}`.pipe(
            Effect.mapError(() => changed),
          );
          if (!owned) return yield* changed;
        }

        const taskAnswer = envelope.taskAnswer;
        const agent =
          delegation?.caller ??
          cancelTask ??
          taskAnswer?.caller ??
          envelope.organizationCaller ??
          envelope.pullRequestCaller;
        if (agent) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail:
              delegation || cancelTask || taskAnswer
                ? "The delegated task caller, turn or project changed."
                : envelope.organizationCaller
                  ? "The thread organization caller or turn changed."
                  : "The pull request caller, turn or project changed.",
          });
          if (delegation) {
            if (
              canonicalCommand.type !== "message.dispatch" ||
              canonicalCommand.createdBy !== "agent" ||
              canonicalCommand.creationSource !== "delegation" ||
              (delegation.followUpTo
                ? canonicalCommand.dispatchMode.type !== "start_immediately" &&
                  canonicalCommand.dispatchMode.type !== "queue_after_active" &&
                  canonicalCommand.dispatchMode.type !== "steer_active" &&
                  canonicalCommand.dispatchMode.type !== "restart_active"
                : canonicalCommand.dispatchMode.type !== "defer_start" ||
                  canonicalCommand.dispatchMode.runSetupScript) ||
              delegation.origin.parentRunId !== agent.runId ||
              delegation.origin.providerInstanceId !== agent.instanceId
            )
              return yield* changed;
          } else if (envelope.organizationCaller) {
            if (
              ![
                "thread.pin",
                "thread.unpin",
                "thread.snooze",
                "thread.unsnooze",
                "thread.unsettle",
              ].includes(canonicalCommand.type)
            )
              return yield* changed;
          } else if (taskAnswer) {
            if (
              canonicalCommand.type !== "thread.user-input.respond" ||
              taskAnswer.origin.providerInstanceId !== agent.instanceId
            )
              return yield* changed;
          } else if (
            !cancelTask &&
            (canonicalCommand.type !== "thread.meta.update" ||
              (canonicalCommand.linkedPullRequest === undefined &&
                !canonicalCommand.pullRequestLinks))
          )
            return yield* changed;
          if (!("threadId" in canonicalCommand)) return yield* changed;
          const owner =
            delegation?.origin.parentThreadId ??
            cancelTask?.parentThreadId ??
            taskAnswer?.origin.parentThreadId ??
            canonicalCommand.threadId;
          const thread = commandReadModel.threads.find((t) => t.id === owner);
          const caller = yield* providerCaller(
            owner,
            envelope.organizationCaller ? "organization" : undefined,
          ).pipe(Effect.mapError(() => changed));
          if (
            !thread ||
            thread.deletedAt ||
            thread.archivedAt ||
            thread.interactionMode === "plan" ||
            !caller ||
            caller.status !== "running" ||
            caller.stopped ||
            caller.runId !== agent.runId ||
            caller.turnId !== agent.turnId ||
            caller.instanceId !== agent.instanceId ||
            thread.session?.activeTurnId !== caller.turnId ||
            thread.session.providerInstanceId !== caller.instanceId ||
            !commandReadModel.projects.some(
              (p) => p.id === thread.projectId && p.workspaceRoot === agent.projectRoot,
            ) ||
            !agent.isCurrent(thread)
          )
            return yield* changed;
          if (delegation?.followUpTo) {
            // The child may have been claimed by a user, moved or changed
            // permissions while this send waited in the command queue.
            if (canonicalCommand.type !== "message.dispatch") return yield* changed;
            const mode = canonicalCommand.dispatchMode;
            const live = mode.type === "steer_active" || mode.type === "restart_active";
            const idle = mode.type === "start_immediately";
            const id = canonicalCommand.threadId;
            const child = commandReadModel.threads.find((t) => t.id === id);
            const previous = yield* followUpSource(sql, id, owner, agent.instanceId).pipe(
              Effect.mapError(() => changed),
            );
            const target = live
              ? yield* followUpSource(sql, id, owner, agent.instanceId, true).pipe(
                  Effect.mapError(() => changed),
                )
              : previous;
            const state = control ?? (yield* sink.threadControl(id));
            const modes = allowedModes(thread.runtimeMode, thread.session.runtimeMode);
            if (
              !child ||
              child.deletedAt ||
              child.archivedAt ||
              child.projectId !== thread.projectId ||
              !previous ||
              !target ||
              Boolean(previous.busy) !== !idle ||
              (idle && previous.unread) ||
              previous.runId !== delegation.followUpTo ||
              target.role !== delegation.origin.role ||
              target.childInstance !== child.modelSelection.instanceId ||
              (live &&
                (!("targetRunId" in mode) ||
                  mode.targetRunId !== target.runId ||
                  !target.turnId ||
                  target.turnId !== delegation.followUpTurn ||
                  child.session?.activeTurnId !== target.turnId ||
                  child.session.status !== "running" ||
                  !state?.hasActiveRun ||
                  state.hasMaintenanceTurn)) ||
              !modes.includes(child.runtimeMode) ||
              (child.session &&
                (!modes.includes(child.session.runtimeMode) ||
                  child.session.providerInstanceId !== target.childInstance ||
                  (idle &&
                    (child.session.activeTurnId ||
                      child.session.status === "running" ||
                      child.session.status === "starting")))) ||
              !state ||
              (idle && (state.hasActiveRun || state.hasQueuedRun || state.hasWaitingRun)) ||
              state.hasOpenRequest ||
              projectionSnapshotQuery.getBackgroundWait?.(id)
            )
              return yield* changed;
          }
        }
        const handoff = envelope.worktreeHandoff;
        let worktreeSelection: ModelSelection | undefined;
        if (handoff) {
          const changed = new OrchestrationCommandInvariantError({
            commandType: canonicalCommand.type,
            detail: "The worktree caller, run or project changed while creating the checkout.",
          });
          if (
            canonicalCommand.type !== "thread.workspace.move" ||
            !movePath ||
            canonicalCommand.projectId !== canonicalCommand.expectedProjectId ||
            canonicalCommand.expectedWorktreePath !== null ||
            canonicalCommand.worktreePath !== movePath ||
            !commandReadModel.projects.some(
              (p) => p.id === canonicalCommand.projectId && p.workspaceRoot === handoff.projectRoot,
            )
          )
            return yield* changed;
          const caller = yield* providerCaller(canonicalCommand.threadId).pipe(
            Effect.mapError(() => changed),
          );
          if (
            !caller ||
            caller.runId !== handoff.runId ||
            caller.turnId !== handoff.turnId ||
            caller.instanceId !== handoff.instanceId ||
            !["running", "completed", "interrupted"].includes(caller.status)
          )
            return yield* changed;
          if (!caller.stopped && caller.status === "running") {
            const run = yield* sink.getRunById(caller.runId).pipe(Effect.mapError(() => changed));
            if (!run || run.modelSelection.instanceId !== caller.instanceId) return yield* changed;
            worktreeSelection = run.modelSelection;
          }
        }
        const worktreeContinuation = handoff ? !!worktreeSelection : undefined;
        const eventBase = yield* decideOrchestrationCommand({
          autoSettlementAt,
          handoff: handoff ? { ...handoff, resume: worktreeSelection } : undefined,
          sideChatTurnId: source?.turnId,
          agentPullRequest: !!envelope.pullRequestCaller,
          sideChatControls,
          // A new checkout gets a private destination, independent of any
          // client path or branch name. A replay uses the committed event.
          movePath,
          launchPath:
            workspace?.type === "worktree"
              ? path.join(worktreesDir, "launch", yield* crypto.randomUUIDv4.pipe(Effect.orDie))
              : workspace?.type === "existing_worktree" &&
                  path.isAbsolute(workspace.worktreePath) &&
                  path.normalize(workspace.worktreePath) === workspace.worktreePath
                ? workspace.worktreePath
                : undefined,
          control,
          preparationRequest:
            canonicalCommand.type === "prepared-run.retry" || canonicalCommand.type === "run.resume"
              ? yield* sink.preparationRequest(canonicalCommand)
              : undefined,
          parkSteer:
            canonicalCommand.type === "message.dispatch" &&
            canonicalCommand.dispatchMode.type === "steer_active" &&
            "targetRunId" in canonicalCommand.dispatchMode &&
            (yield* sink.shouldPark(
              canonicalCommand.threadId,
              canonicalCommand.dispatchMode.targetRunId,
            )),
          promotion:
            canonicalCommand.type === "queued-message.promote-to-steer"
              ? yield* sink.promotion(canonicalCommand)
              : undefined,
          waitingMessage:
            canonicalCommand.type === "queued-run.edit"
              ? yield* sink.waitingMessage(canonicalCommand)
              : undefined,
          command: canonicalCommand,
          readModel: commandReadModel,
        }).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            isOrchestrationCommandInvariantError(cause)
              ? cause
              : new OrchestrationCommandInvariantError({
                  commandType: envelope.command.type,
                  detail: "Failed to generate an event identifier.",
                  cause,
                }),
          ),
        );
        const events = Array.isArray(eventBase) ? eventBase : [eventBase];
        const planned =
          notice || taskAnswer || envelope.peerAnswer || delegation
            ? events.map((event) => {
                if (
                  notice &&
                  (event.type === "thread.message-sent" ||
                    (notice.questionIds && event.type === "thread.turn-start-requested"))
                )
                  return { ...event, metadata: { ...event.metadata, delegatedCompletion: notice } };
                if (envelope.peerAnswer && event.type === "thread.user-input-response-requested")
                  return {
                    ...event,
                    metadata: { ...event.metadata, peerAnswer: envelope.peerAnswer },
                  };
                if (taskAnswer && event.type === "thread.user-input-response-requested")
                  return {
                    ...event,
                    metadata: { ...event.metadata, delegatedAnswer: taskAnswer.origin },
                  };
                if (
                  delegation &&
                  (event.type === "thread.turn-start-requested" ||
                    event.type === "thread.created" ||
                    (!reroute && delegation.followUpTurn && event.type === "thread.message-sent"))
                )
                  return {
                    ...event,
                    metadata: { ...event.metadata, delegatedTask: delegation.origin },
                  };
                return event;
              })
            : events;
        const write = Effect.gen(function* () {
          // Claim a directory only after replay and invariants have succeeded.
          // The move receipt keeps the caller's original selection. The thread
          // projection and outbox both see the server-allocated working path.
          const folder = yield* managedFolders.forCommand(canonicalCommand, commandReadModel);
          const eventBases =
            folder === undefined
              ? planned
              : planned.map((event) =>
                  event.type === "thread.created" || event.type === "thread.meta-updated"
                    ? {
                        ...event,
                        payload: { ...event.payload, branch: null, worktreePath: folder },
                      }
                    : event,
                );
          return yield* sink.writeWithEffects(
            effective,
            aggregateRef,
            eventBases,
            commandReadModel,
            envelope.origin,
            source?.history,
            stopOwner,
            peerStart,
          );
        });
        const commitMove = (target: ThreadId | readonly ThreadId[]) =>
          workspaceActivity.move(
            target,
            write.pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  for (const event of result.committedEvents) {
                    if (event.type === "thread.meta-updated" && event.payload.workspaceMove)
                      workspaceActivity.moved(
                        event.payload.threadId,
                        event.sequence,
                        event.occurredAt,
                      );
                  }
                }),
              ),
            ),
          );
        let commit = write;
        if (canonicalCommand.type === "thread.workspace.move") {
          commit = commitMove(canonicalCommand.threadId);
        } else if (canonicalCommand.type === "project.workspace.repair") {
          const command = canonicalCommand;
          const reject = (detail: string) =>
            new OrchestrationCommandInvariantError({ commandType: command.type, detail });
          // Check the old path last. Never repoint an existing or inaccessible root.
          if (!(yield* workspaceIsMissing(fs, command.expectedMissingWorkspaceRoot)))
            return yield* reject(
              "The original project folder must be missing. Check the folder and try again.",
            );
          const targets = planned.flatMap((event) =>
            event.type === "thread.meta-updated" && event.payload.workspaceMove
              ? [event.payload.threadId]
              : [],
          );
          const hasWork = projectionSnapshotQuery.hasBackgroundWork;
          if (!hasWork || targets.some(hasWork))
            return yield* reject("Stop background work before changing the project folder.");
          commit = commitMove(targets);
        }
        const committedCommand = yield* commit;
        for (const event of committedCommand.committedEvents) {
          if (event.type === "thread.deleted") workspaceActivity.forget(event.payload.threadId);
        }
        commandReadModel = committedCommand.nextCommandReadModel;
        shellChanges.record(committedCommand.committedEvents);
        for (const cleanup of committedCommand.attachmentCleanups) {
          yield* cleanup;
        }
        for (const [index, event] of committedCommand.committedEvents.entries()) {
          yield* PubSub.publish(eventPubSub, event);
          if (index === 0) {
            yield* Metric.update(
              Metric.withAttributes(
                orchestrationCommandAckDuration,
                metricAttributes({
                  ...baseMetricAttributes,
                  ackEventType: event.type,
                }),
              ),
              Duration.millis(Math.max(0, (yield* Clock.currentTimeMillis) - envelope.startedAtMs)),
            );
          }
        }
        return {
          sequence: committedCommand.lastSequence,
          ...(worktreeContinuation === undefined ? {} : { worktreeContinuation }),
        };
      }).pipe(Effect.withSpan(`orchestration.command.${envelope.command.type}`)),
    ).pipe(
      Effect.flatMap((exit) =>
        Effect.gen(function* () {
          const outcome = Exit.isSuccess(exit)
            ? "success"
            : Cause.hasInterruptsOnly(exit.cause)
              ? "interrupt"
              : "failure";
          yield* Metric.update(
            Metric.withAttributes(
              orchestrationCommandDuration,
              metricAttributes(baseMetricAttributes),
            ),
            Duration.millis(Math.max(0, (yield* Clock.currentTimeMillis) - processingStartedAtMs)),
          );
          yield* Metric.update(
            Metric.withAttributes(
              orchestrationCommandsTotal,
              metricAttributes({
                ...baseMetricAttributes,
                outcome,
              }),
            ),
            1,
          );

          if (Exit.isSuccess(exit)) {
            yield* Deferred.succeed(envelope.result, exit.value);
            return;
          }

          const error = Cause.squash(exit.cause) as OrchestrationDispatchError;
          if (
            !isOrchestrationCommandPreviouslyRejectedError(error) &&
            !isOrchestrationCommandIdConflictError(error)
          ) {
            yield* reconcileReadModelAfterDispatchFailure.pipe(
              Effect.catch(() =>
                Effect.logWarning(
                  "failed to reconcile orchestration read model after dispatch failure",
                ).pipe(
                  Effect.annotateLogs({
                    commandId: envelope.command.commandId,
                    snapshotSequence: commandReadModel.snapshotSequence,
                  }),
                ),
              ),
            );

            // A pending close keeps the same ID while background work drains.
            // A temporary block must not reject that ID permanently.
            if (!envelope.afterRun && isOrchestrationCommandInvariantError(error)) {
              yield* commandReceiptRepository
                .insert({
                  commandType: envelope.command.type,
                  commandId: envelope.command.commandId,
                  aggregateKind: aggregateRef.aggregateKind,
                  aggregateId: aggregateRef.aggregateId,
                  acceptedAt: yield* nowIso,
                  resultSequence: commandReadModel.snapshotSequence,
                  status: "rejected",
                  error: error.message,
                })
                .pipe(Effect.catch(() => Effect.void));
            }
          }

          yield* Deferred.fail(envelope.result, error);
        }),
      ),
    );
  };

  const eventLog = yield* startEventLog.pipe(Effect.orDie);
  yield* projectionPipeline.bootstrap;
  commandReadModel = yield* projectionSnapshotQuery
    .getCommandReadModel()
    .pipe(Effect.flatMap(workspaceIdentity.canonicalizeReadModel));

  const worker = Effect.forever(Queue.take(commandQueue).pipe(Effect.flatMap(processEnvelope)));
  yield* Effect.forkScoped(worker);
  yield* Effect.logDebug("orchestration engine started").pipe(
    Effect.annotateLogs({ sequence: commandReadModel.snapshotSequence }),
  );

  const readEvents: OrchestrationEngineShape["readEvents"] = (fromSequenceExclusive, limit) =>
    eventStore.readFromSequence(fromSequenceExclusive, limit);

  const dispatch: OrchestrationEngineShape["dispatch"] = (command, options) =>
    Effect.gen(function* () {
      const result = yield* Deferred.make<CommandDispatchResult, OrchestrationDispatchError>();
      yield* Queue.offer(commandQueue, {
        origin: options?.origin,
        automaticSettlement: options?.automaticSettlement,
        worktreeHandoff: options?.worktreeHandoff,
        pullRequestCaller: options?.pullRequestCaller,
        organizationCaller: options?.organizationCaller,
        afterRun: options?.afterRun,
        taskAnswer: options?.taskAnswer,
        peerAnswer: options?.peerAnswer,
        peerStart: options?.peerStart,
        taskNotice: options?.taskNotice,
        taskCancellation: options?.taskCancellation,
        parentTaskStop: options?.parentTaskStop,
        delegation: options?.delegation,
        command,
        result,
        startedAtMs: yield* Clock.currentTimeMillis,
      });
      return yield* Deferred.await(result);
    });

  return {
    readEvents,
    eventLog,
    workspaceActivity,
    replayThread: eventStore.replayThread,
    replayShell: (afterSequence, throughSequence) =>
      Effect.suspend(() => {
        const changes = shellChanges.changesAfter(afterSequence, throughSequence);
        return changes === undefined
          ? eventStore.replayShell(afterSequence, throughSequence)
          : Effect.succeed(changes);
      }),
    dispatch,
    replayCommand,
    subscribeDomainEvents: PubSub.subscribe(eventPubSub).pipe(Effect.map(Stream.fromSubscription)),
    // Each access creates a fresh PubSub subscription so that multiple
    // consumers (wsServer, ProviderRuntimeIngestion, CheckpointReactor, etc.)
    // each independently receive all domain events.
    get streamDomainEvents(): OrchestrationEngineShape["streamDomainEvents"] {
      return Stream.fromPubSub(eventPubSub);
    },
    // The command read model's snapshotSequence tracks the latest committed
    // event sequence (updated on the worker fiber). A plain property read is a
    // consistent, committed value — reassignment of `commandReadModel` is
    // atomic on the single-threaded event loop.
    latestSequence: Effect.sync(() => commandReadModel.snapshotSequence),
  } satisfies OrchestrationEngineShape;
});

export const OrchestrationEngineLive = Layer.effect(
  OrchestrationEngineService,
  makeOrchestrationEngine,
);
