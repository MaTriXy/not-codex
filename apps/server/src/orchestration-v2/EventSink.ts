import { handoffActivity } from "./HandoffDisplay.ts";
import { prepareRecoveredQuestions, answerRecovered } from "./RecoveredQuestions.ts";
import { makeTaskGrant, type PeerTaskStart } from "../peer/TaskGrant.ts";
import { stillDelegated } from "./DelegatedFollowUp.ts";
import { workspaceBaseRef } from "../checkpointing/Utils.ts";
import { EventId } from "@notcodex/contracts";
import type {
  ChatAttachment,
  MessageId,
  OrchestrationV2QueuedRunEdit,
  OrchestrationClientOrigin,
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  ProjectId,
  ProviderHistoryExchange,
  TurnId,
  RunId,
  ThreadId,
} from "@notcodex/contracts";
import { isNativeResumeProvider, canSteerWithModel } from "@notcodex/shared/waitingRuns";
import { modelSelectionsEqual } from "@notcodex/shared/model";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { projectEvent } from "../orchestration/projector.ts";
import { OrchestrationProjectionPipeline } from "../orchestration/Services/ProjectionPipeline.ts";
import { toPersistenceSqlError } from "../persistence/Errors.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import { makeTaskNoticeStore } from "./TaskNoticeStore.ts";
import { makeEffectOutbox } from "./EffectOutbox.ts";
import { runIdForTurn } from "./QueuedRunOrder.ts";

// Keep the existing wire events and read model until every client can consume V2.
// The database commit is the boundary for provider work and post-commit cleanup.
export const makeEventSink = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* OrchestrationEventStore;
  const projectionPipeline = yield* OrchestrationProjectionPipeline;
  const commandReceiptRepository = yield* OrchestrationCommandReceiptRepository;
  const notices = yield* makeTaskNoticeStore;
  const grants = yield* makeTaskGrant;
  const outbox = yield* makeEffectOutbox;

  // A restarted command model need not contain older messages. Resolve the
  // original user message by the durable run, then recheck it on commit.
  const waitingMessage = Effect.fn("EventSink.waitingMessage")(function* (
    command: OrchestrationV2QueuedRunEdit,
  ) {
    const [message] = yield* sql<{ messageId: MessageId; createdAt: string }>`
      SELECT m.message_id AS "messageId",m.created_at AS "createdAt"
      FROM orchestration_v2_effect_outbox e
      JOIN orchestration_v2_projection_runs r ON r.run_id=e.effect_id AND r.thread_id=e.thread_id
      JOIN projection_thread_messages m ON m.thread_id=r.thread_id
        AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
      WHERE e.effect_id=${command.runId} AND e.thread_id=${command.threadId}
        AND e.status='pending' AND e.effect_type='provider-turn.wait'
        AND r.status='queued' AND m.role='user' AND m.turn_id IS NULL`;
    return message;
  });
  const ownsEditAttachments = Effect.fn("EventSink.ownsEditAttachments")(function* (
    command: OrchestrationV2QueuedRunEdit,
    messageId: MessageId,
  ) {
    if (command.attachments === undefined) return command.attachmentClaims === undefined;
    if (!command.attachmentClaims) return false;
    const fresh = new Set(command.attachmentClaims.ids);
    const ids = new Set(command.attachments.map((a) => a.id));
    if (ids.size !== command.attachments.length) return false;
    const retained = command.attachments.filter((a) => !fresh.has(a.id));
    if (!retained.length) return true;
    // A thread-scoped filename is insufficient. A different queued message
    // can own a file in that same thread, or a previous edit may have removed it.
    const current = yield* sql<ChatAttachment>`
      SELECT json_extract(a.value,'$.id') AS id,json_extract(a.value,'$.type') AS type,
        json_extract(a.value,'$.name') AS name,json_extract(a.value,'$.mimeType') AS "mimeType",
        json_extract(a.value,'$.sizeBytes') AS "sizeBytes"
      FROM projection_thread_messages m,json_each(m.attachments_json) a
      WHERE m.thread_id=${command.threadId} AND m.message_id=${messageId}`;
    return retained.every((item) =>
      current.some(
        (previous) =>
          previous.id === item.id &&
          previous.type === item.type &&
          previous.name === item.name &&
          previous.mimeType === item.mimeType &&
          previous.sizeBytes === item.sizeBytes,
      ),
    );
  });

  const turnRequest = Effect.fn("EventSink.turnRequest")(function* (
    sequence: number,
    threadId: ThreadId,
    runId: RunId,
  ) {
    const source = yield* Stream.runHead(eventStore.readFromSequence(sequence - 1, 1));
    if (
      Option.isSome(source) &&
      source.value.type === "thread.turn-start-requested" &&
      source.value.sequence === sequence &&
      source.value.payload.threadId === threadId &&
      runIdForTurn(source.value) === runId
    )
      return source.value.payload;
  });
  const writeWithEffects = Effect.fn("EventSink.writeWithEffects")(function* (
    command: OrchestrationCommand,
    aggregate: {
      readonly aggregateKind: "project" | "thread";
      readonly aggregateId: ProjectId | ThreadId;
    },
    eventBases: ReadonlyArray<Omit<OrchestrationEvent, "sequence">>,
    commandReadModel: OrchestrationReadModel,
    origin: OrchestrationClientOrigin | undefined,
    forkHistory?: ReadonlyArray<ProviderHistoryExchange>,
    parentTaskStop?: ThreadId,
    peerStart?: PeerTaskStart,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (peerStart) {
            const event = eventBases.find(
              (e) =>
                e.type ===
                (peerStart.followUp?.live ? "thread.message-sent" : "thread.turn-start-requested"),
            );
            if (!event || command.type !== "message.dispatch")
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "The linked task requires an initial run.",
              });
            yield* grants.claim(peerStart, command.threadId, event.eventId);
          }
          const committedEvents: OrchestrationEvent[] = [];
          const attachmentCleanups: Effect.Effect<void>[] = [];
          let nextCommandReadModel = commandReadModel;
          const accept = (acceptedAt: string, resultSequence: number) =>
            commandReceiptRepository.insert({
              commandType: command.type,
              commandId: command.commandId,
              aggregateKind: aggregate.aggregateKind,
              aggregateId: aggregate.aggregateId,
              acceptedAt,
              resultSequence,
              status: "accepted",
              error: null,
            });
          if (command.type === "thread.side-chat.discard-unused") {
            // Check in the same transaction as deletion. A send from another
            // client may already have committed since the tab was closed.
            const thread = commandReadModel.threads.find((t) => t.id === command.threadId);
            const deletion = eventBases[0];
            if (!thread || deletion?.type !== "thread.deleted" || eventBases.length !== 1)
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "Expected a single side chat deletion.",
              });
            if (
              thread.session ||
              thread.latestTurn ||
              (yield* sql`SELECT 1 WHERE
                EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${command.threadId})
                OR EXISTS (SELECT 1 FROM projection_thread_messages WHERE thread_id=${command.threadId})`)
                .length
            ) {
              // Record the no-op so a retry cannot delete the chat later.
              const lastSequence = commandReadModel.snapshotSequence;
              yield* accept(deletion.occurredAt, lastSequence);
              return { committedEvents, attachmentCleanups, lastSequence, nextCommandReadModel };
            }
          }
          if (command.type === "run.resume") {
            const control = yield* outbox.runs.threadControl(command.threadId);
            if (
              !control ||
              control.hasActiveRun ||
              control.hasOpenRequest ||
              (command.native &&
                !(yield* outbox.handoffs.interrupted(command.threadId, command.runId))) ||
              (yield* outbox.preparations.resumeSequence(command)) === undefined
            )
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "This thread can no longer resume that request.",
              });
          }
          if (command.type === "thread.merge_back") yield* outbox.mergeBacks.stage(command);
          if (command.type === "message.dispatch" || command.type === "thread.turn.start") {
            const input = command.type === "message.dispatch" ? command.text : command.message.text;
            const transfer = yield* outbox.mergeBacks.prepare(command.threadId, input).pipe(
              Effect.catchTag("SchemaError", () =>
                Effect.fail(
                  new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "Select the fork reply again. The saved context is unreadable.",
                  }),
                ),
              ),
            );
            if (
              transfer &&
              (command.freshContext ||
                !transfer.message ||
                (command.type === "message.dispatch" &&
                  command.dispatchMode.type !== "start_immediately"))
            )
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: command.freshContext
                  ? "Send a message without /clear to apply the merged context first."
                  : "Fork context is pending. Send a short, ordinary message directly in the parent thread first.",
              });
          }
          if (
            (command.type === "thread.turn.start" ||
              (command.type === "message.dispatch" &&
                command.dispatchMode.type === "start_immediately")) &&
            command.freshContext
          ) {
            // A session restored from the earlier engine may have no V2 run.
            const session = commandReadModel.threads.find(
              (t) => t.id === command.threadId,
            )?.session;
            if (
              session?.status === "running" ||
              session?.status === "starting" ||
              (yield* outbox.handoffs.isBusy(command.threadId)) ||
              (yield* outbox.runs.threadControl(command.threadId))?.hasOpenRequest
            )
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail:
                  "Queue this message or wait for the current turn before starting a fresh session.",
              });
          }
          if (command.type === "project.workspace.repair") {
            const [blocked] = yield* sql<{ title: string }>`SELECT title FROM projection_threads
              WHERE project_id=${command.projectId} AND deleted_at IS NULL AND worktree_path IS NULL
              AND (pending_approval_count>0 OR pending_user_input_count>0) LIMIT 1`;
            if (blocked)
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail:
                  "Answer pending requests in “" +
                  blocked.title +
                  "” before changing the project folder.",
              });
          }

          if (
            command.type === "thread.side-chat.create" &&
            (yield* sql`SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${command.sourceThreadId} AND status='preparing' LIMIT 1`)
              .length
          )
            return yield* new OrchestrationCommandInvariantError({
              commandType: command.type,
              detail: "Wait for workspace preparation before starting a side chat.",
            });
          // Immediate delivery cannot pre-empt a checkout which has not
          // finished preparing. Explicitly queued follow-ups wait as usual.
          if (
            (command.type === "thread.turn.start" ||
              (command.type === "message.dispatch" &&
                command.dispatchMode.type === "start_immediately")) &&
            (yield* sql`SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${command.threadId} AND status='preparing' LIMIT 1`)
              .length
          ) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: command.type,
              detail:
                "Workspace preparation is still in progress. Queue the message or wait for setup.",
            });
          }
          if (
            (command.type === "thread.turn.start" ||
              (command.type === "message.dispatch" &&
                command.dispatchMode.type !== "queue_after_active")) &&
            (yield* outbox.restart.pending(command.threadId)).length
          ) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: command.type,
              detail: "A restart is already pending. Queue this message or wait for the new turn.",
            });
          }
          const restart =
            command.type === "message.dispatch" && command.dispatchMode.type === "restart_active"
              ? yield* outbox.restart.validate(
                  command,
                  commandReadModel.threads.find((t) => t.id === command.threadId)?.session
                    ?.activeTurnId ?? null,
                )
              : undefined;
          const steering = yield* Effect.gen(function* () {
            if (command.type !== "message.dispatch" || command.dispatchMode.type !== "steer_active")
              return;
            const thread = commandReadModel.threads.find((t) => t.id === command.threadId);
            const activeTurnId = thread?.session?.activeTurnId ?? null;
            const parked = eventBases.some(
              (event) =>
                event.type === "thread.turn-start-requested" &&
                "steerWhenReadyRunId" in event.payload,
            );
            const target =
              parked && "targetRunId" in command.dispatchMode
                ? yield* outbox.steering.starting(
                    command.threadId,
                    command.dispatchMode.targetRunId,
                  )
                : yield* outbox.steering.target(command.threadId, activeTurnId);
            if (
              !target ||
              ("targetRunId" in command.dispatchMode &&
                command.dispatchMode.targetRunId !== target.id) ||
              (command.modelSelection &&
                !canSteerWithModel(
                  target.provider,
                  target.modelSelection,
                  command.modelSelection,
                )) ||
              (yield* sql`SELECT 1 FROM projection_thread_messages WHERE thread_id=${command.threadId} AND message_id=${command.messageId}`)
                .length
            )
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "The message does not match the active run or has already been sent.",
              });

            const requested =
              command.modelSelection ??
              (target.provider === "claudeAgent" &&
              thread?.modelSelection.instanceId === target.modelSelection.instanceId
                ? thread.modelSelection
                : undefined);
            return {
              modelSelection: requested ?? target.modelSelection,
              requested,
              origin: {
                type: "steer_active" as const,
                steerTargetRunId: target.id,
                turnId: parked ? null : activeTurnId,
              },
            };
          });
          const events = [...eventBases];
          const stoppedQuestion = yield* prepareRecoveredQuestions(
            sql,
            outbox.runs,
            command,
            events,
            commandReadModel.threads,
          );

          // A parent cancellation removes only its own waiting sends. Write
          // these events before the interrupt so replay still finds the
          // original run last. A stale interrupt rolls the batch back.
          if (parentTaskStop && command.type === "run.interrupt") {
            const base = eventBases[0];
            if (!base || base.type !== "thread.turn-interrupt-requested")
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "Missing delegated interrupt.",
              });
            const waiting = yield* sql<{ runId: RunId }>`SELECT e.event_id AS runId
              FROM orchestration_v2_projection_runs r JOIN orchestration_events e ON e.event_id=r.run_id
              JOIN orchestration_events original ON original.event_id=${command.runId} AND original.stream_id=e.stream_id
              WHERE r.thread_id=${command.threadId} AND r.status='queued' AND r.run_id<>${command.runId}
                AND e.event_type='thread.turn-start-requested' AND e.command_id GLOB 'delegate-*'
                AND json_extract(e.payload_json,'$.queueAfterActive')=1 AND ${stillDelegated(sql)}
                AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${parentTaskStop}
                AND json_extract(original.metadata_json,'$.delegatedTask.parentThreadId')=${parentTaskStop}
                AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=
                    json_extract(original.metadata_json,'$.delegatedTask.providerInstanceId')
              ORDER BY r.ordinal`;
            const removals = waiting.map(({ runId }) => ({
              ...base,
              eventId: EventId.make(base.eventId + "-remove-" + runId),
              payload: { threadId: command.threadId, runId, createdAt: base.occurredAt },
            }));
            events.unshift(...removals);
          }

          const promotion =
            command.type === "queued-message.promote-to-steer"
              ? yield* outbox.steering.promotion(command)
              : undefined;
          const pick = promotion?.steerModelSelection ?? steering?.requested;
          if (
            pick &&
            (command.type === "message.dispatch" ||
              command.type === "queued-message.promote-to-steer")
          ) {
            const thread = commandReadModel.threads.find((t) => t.id === command.threadId);
            const message = events.find(
              (e) => e.type === "thread.message-sent" && !("queueAfterActive" in e.payload),
            );
            // Persist the picker and the delivery together. The last event must
            // remain the message so a retried command can validate its receipt.
            if (thread && message && !modelSelectionsEqual(thread.modelSelection, pick)) {
              if (thread.modelSelection.instanceId !== pick.instanceId)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The selected provider changed before steering.",
                });
              events.splice(events.indexOf(message), 0, {
                ...message,
                eventId: EventId.make(message.eventId + "-selection"),
                type: "thread.meta-updated",
                payload: {
                  threadId: thread.id,
                  modelSelection: pick,
                  updatedAt: message.occurredAt,
                },
              });
            }
          }
          if (command.type === "thread.session.set") {
            const thread = commandReadModel.threads.find((t) => t.id === command.threadId);
            const base = eventBases.find((e) => e.type === "thread.session-set");
            if (thread && base) {
              const activeTurnId = command.session.activeTurnId;
              if (command.unsentWorkspaceRun) {
                const { runId, requestSequence } = command.unsentWorkspaceRun;
                if (
                  command.session.status !== "error" ||
                  !(yield* outbox.preparations.markUnsent(
                    command.threadId,
                    runId,
                    requestSequence,
                    command.createdAt,
                  ))
                )
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "The missing workspace no longer owns this pending request.",
                  });
                yield* outbox.runs.settle(runId, "failed", command.createdAt);
              }
              if (command.missingClaudeSessionId) {
                const instanceId = command.session.providerInstanceId;
                if (
                  command.session.status !== "error" ||
                  command.session.providerName !== "claudeAgent" ||
                  !instanceId ||
                  instanceId !==
                    (thread.session?.providerInstanceId ?? thread.modelSelection.instanceId) ||
                  (thread.session?.activeTurnId && thread.session.activeTurnId !== activeTurnId) ||
                  !(yield* outbox.handoffs.retireMissingClaudeSession(
                    thread.id,
                    base.eventId,
                    instanceId,
                    command.missingClaudeSessionId,
                  ))
                )
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "This Claude resume no longer owns the saved session.",
                  });
              }
              if (command.backgroundWake) {
                const owner =
                  thread.session?.providerInstanceId ?? thread.modelSelection.instanceId;
                if (
                  !activeTurnId ||
                  command.session.status !== "running" ||
                  command.session.providerName !== "claudeAgent" ||
                  command.session.providerInstanceId !== owner ||
                  thread.archivedAt ||
                  thread.deletedAt ||
                  thread.providerSwitchTarget ||
                  thread.session?.activeTurnId ||
                  thread.session?.status === "starting" ||
                  thread.session?.status === "stopped" ||
                  (yield* outbox.runs.hasAssignedTurn(thread.id)) ||
                  (yield* sql`SELECT 1 FROM projection_turns WHERE thread_id=${thread.id} AND turn_id=${activeTurnId} LIMIT 1`)
                    .length
                )
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "This provider wake no longer owns the idle thread.",
                  });
              }
              const started =
                command.session.status === "running" &&
                activeTurnId &&
                activeTurnId !== thread.session?.activeTurnId;
              const receivingTurn = started
                ? activeTurnId
                : command.session.status === "ready" && !thread.session?.activeTurnId
                  ? command.completedTurnId
                  : undefined;
              if (receivingTurn && command.session.providerInstanceId && !command.backgroundWake) {
                const activity = yield* handoffActivity(
                  sql,
                  thread.id,
                  command.session.providerInstanceId,
                  receivingTurn,
                  base.occurredAt,
                );
                if (activity)
                  events.unshift({
                    ...base,
                    eventId: activity.id,
                    type: "thread.activity-appended",
                    payload: { threadId: thread.id, activity },
                  });
              }
              if (started && activeTurnId) {
                const [fresh] = yield* sql`UPDATE orchestration_v2_context_boundaries AS b
                  SET first_turn_id=${activeTurnId} WHERE thread_id=${thread.id} AND first_turn_id IS NULL
                  AND EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r
                    WHERE r.thread_id=b.thread_id AND r.run_id=b.run_id AND r.status IN ('starting','running'))
                  RETURNING run_id`;
                if (fresh) {
                  const eventId = EventId.make(base.eventId + "-fresh");
                  events.unshift({
                    ...base,
                    eventId,
                    type: "thread.activity-appended",
                    payload: {
                      threadId: thread.id,
                      activity: {
                        id: eventId,
                        tone: "info",
                        kind: "context.fresh-session",
                        summary: "Started a fresh session",
                        payload: {},
                        turnId: activeTurnId,
                        createdAt: base.occurredAt,
                      },
                    },
                  });
                }
              }
              if (
                command.completedTurnId &&
                command.nativeForkPoint &&
                command.session.status === "ready"
              ) {
                yield* outbox.handoffs.rememberNativeReply(
                  thread.id,
                  command.completedTurnId,
                  command.nativeForkPoint,
                );
              }
              if (command.unreadSteers || command.completedTurnId)
                events.push(...(yield* outbox.steering.recoverUnread(command, thread, base)));
              const continuation = yield* outbox.restart.terminal(command, thread, base);
              if (continuation) events.push(continuation);
            }
          }
          // A restart and any pinned return change the visible selection and
          // schedule their context transfer in the same commit as the start.
          if (
            command.type === "thread.session.set" ||
            command.type === "thread.queued-turn.release"
          ) {
            const thread = commandReadModel.threads.find((t) => t.id === command.threadId);
            const start = events.find((e) => e.type === "thread.turn-start-requested");
            if (
              thread &&
              start &&
              start.type === "thread.turn-start-requested" &&
              "releasedRunId" in start.payload &&
              start.payload.releasedRunId
            ) {
              const threadId = thread.id;
              const id = start.payload.releasedRunId;
              const source = thread.session?.providerInstanceId ?? thread.modelSelection.instanceId;
              const selection =
                command.type === "thread.session.set"
                  ? start.payload.modelSelection
                  : (yield* outbox.handoffs.returnOwner(threadId, id))
                    ? (yield* outbox.runs.getById(id))?.modelSelection
                    : undefined;
              if (
                selection &&
                (selection.instanceId !== source ||
                  !modelSelectionsEqual(selection, thread.modelSelection))
              ) {
                const eventId = EventId.make(start.eventId + "-selection");
                const switching = selection.instanceId !== source;
                if (switching)
                  yield* outbox.handoffs.switchForRestart(
                    threadId,
                    eventId,
                    selection.instanceId,
                    source,
                  );
                events.splice(events.indexOf(start), 0, {
                  ...start,
                  eventId,
                  type: "thread.meta-updated",
                  payload: {
                    threadId,
                    modelSelection: selection,
                    updatedAt: start.occurredAt,
                    ...(switching ? { providerSwitch: true as const } : {}),
                  },
                });
              }
            }
          }
          for (const nextEvent of events) {
            let event = nextEvent;
            if (restart && nextEvent.type === "thread.message-sent") {
              event = { ...nextEvent, payload: { ...nextEvent.payload, restart } };
            }
            if (
              (command.type === "thread.meta.update" ||
                command.type === "thread.model-selection.set") &&
              command.modelSelection !== undefined
            ) {
              const pending = yield* outbox.handoffs.pending(command.threadId);
              if (pending && pending.target !== command.modelSelection.instanceId) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail:
                    "The selected provider changed. Refresh the thread before updating its model.",
                });
              }
            }
            if (
              nextEvent.type === "thread.meta-updated" &&
              "workspaceMove" in nextEvent.payload &&
              nextEvent.payload.workspaceMove
            ) {
              const { threadId } = nextEvent.payload;
              const thread = nextCommandReadModel.threads.find((row) => row.id === threadId);
              if (
                !thread ||
                !(yield* outbox.handoffs.schedule(
                  threadId,
                  nextEvent.eventId,
                  thread.modelSelection.instanceId,
                  undefined,
                ))
              ) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "Finish active or queued work before changing workspace.",
                });
              }
              yield* outbox.handoffs.invalidate(threadId);
              yield* sql`INSERT INTO orchestration_v2_workspace_checkpoint_bases (thread_id, turn_count, checkpoint_ref)
                SELECT ${threadId}, COALESCE(MAX(checkpoint_turn_count),0), ${workspaceBaseRef(threadId, nextEvent.eventId)}
                FROM projection_turns WHERE thread_id=${threadId}
                ON CONFLICT(thread_id) DO UPDATE SET turn_count=excluded.turn_count,checkpoint_ref=excluded.checkpoint_ref`;
              // The next turn must start in the destination even after a crash before
              // the live adapter receives its stop. Keep the binding for routing that stop.
              yield* sql`UPDATE provider_session_runtime SET resume_cursor_json=NULL,status='stopped',runtime_payload_json=NULL WHERE thread_id=${threadId}`;
            }
            if (command.type === "provider.switch") {
              const thread = nextCommandReadModel.threads.find(
                (candidate) => candidate.id === command.threadId,
              );
              if (
                !thread ||
                !(yield* outbox.handoffs.schedule(
                  command.threadId,
                  nextEvent.eventId,
                  command.modelSelection.instanceId,
                  thread.session?.providerInstanceId ?? thread.modelSelection.instanceId,
                ))
              ) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "Finish active and queued runs before switching providers.",
                });
              }
            }
            if (
              command.type === "queued-run.edit" &&
              (nextEvent.type !== "thread.message-sent" ||
                !("messageId" in nextEvent.payload) ||
                (yield* waitingMessage(command))?.messageId !== nextEvent.payload.messageId)
            ) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "This message is no longer waiting on this thread.",
              });
            }
            if (
              command.type === "queued-run.edit" &&
              "messageId" in nextEvent.payload &&
              !(yield* ownsEditAttachments(command, nextEvent.payload.messageId))
            ) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "Attachments must belong to this queued message or be new uploads.",
              });
            }
            if (
              command.type === "queued-run.edit" &&
              command.modelSelection &&
              !(yield* outbox.runs.editWaitingModel(
                command.threadId,
                command.runId,
                command.modelSelection,
              ))
            ) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "A queued edit must keep the original provider instance.",
              });
            }
            if (command.type === "queued-run.start" || command.type === "queue.resume") {
              // Reorder and resume in one command transaction. Activation still
              // passes through the normal workspace, provider and claim checks.
              const first = yield* outbox.nextWaiting(command.threadId, true);
              if (!first)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The thread must be stopped with a waiting message.",
                });
              const run = yield* outbox.runs.getById(first.runId);
              if (!run?.queueHeld)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The queue is not held.",
                });
              if (
                command.type === "queued-run.start" &&
                command.runId !== first.runId &&
                !(yield* outbox.reorderWaiting({ ...command, beforeRunId: first.runId }))
              )
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "This message is no longer waiting on this thread.",
                });
              yield* outbox.setQueueHeld(command.threadId, false);
            }
            if (
              nextEvent.type === "thread.meta-updated" &&
              "queueMove" in nextEvent.payload &&
              nextEvent.payload.queueMove &&
              !(yield* outbox.reorderWaiting({
                threadId: nextEvent.payload.threadId,
                ...nextEvent.payload.queueMove,
              }))
            ) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: "Both positions must refer to distinct waiting runs on this thread.",
              });
            }
            if (command.type === "prepared-run.fail") yield* outbox.preparations.fail(command);
            if (
              command.type === "prepared-run.retry" ||
              (command.type === "thread.queued-turn.release" &&
                nextEvent.type !== "thread.meta-updated")
            ) {
              if (command.type === "thread.queued-turn.release") {
                const waiting = yield* outbox.nextWaiting(command.threadId);
                if (waiting?.runId !== command.runId)
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "The queued run is no longer eligible for delivery.",
                  });
              }
              // A concurrent edit can commit after the reactor reads the
              // original start event. Resolve the selection at release time.
              const run = yield* outbox.runs.getById(command.runId);
              if (
                !run ||
                run.threadId !== command.threadId ||
                run.status !== (command.type === "prepared-run.retry" ? "failed" : "queued") ||
                nextEvent.type !== "thread.turn-start-requested" ||
                !("releasedRunId" in nextEvent.payload) ||
                nextEvent.payload.releasedRunId !== command.runId ||
                nextEvent.payload.messageId !== run.userMessageId
              )
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The waiting run no longer matches this message.",
                });
              // Pin even a selection equal to the thread default. Otherwise
              // the previous active session's model can win at dispatch.
              event = {
                ...nextEvent,
                payload: { ...nextEvent.payload, modelSelection: run.modelSelection },
              };
            }
            if (
              command.type === "queued-message.promote-to-steer" &&
              nextEvent.type === "thread.message-sent"
            ) {
              const current = promotion;
              if (
                !current ||
                (yield* outbox.cancelQueued(
                  { ...command, type: "queued-run.cancel", runId: command.queuedRunId },
                  nextEvent.occurredAt,
                )) !== current.messageId
              )
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The waiting message changed before steering.",
                });
              event = { ...nextEvent, payload: { ...current, updatedAt: nextEvent.occurredAt } };
            }
            if (steering) {
              if (
                nextEvent.type === "thread.message-sent" &&
                !("queueAfterActive" in nextEvent.payload)
              ) {
                event = {
                  ...nextEvent,
                  payload: {
                    ...nextEvent.payload,
                    steerTargetRunId: steering.origin.steerTargetRunId,
                    ...(steering.requested ? { steerModelSelection: steering.requested } : {}),
                  },
                };
              } else if (nextEvent.type === "thread.turn-start-requested") {
                event = {
                  ...nextEvent,
                  payload: {
                    ...nextEvent.payload,
                    ...(steering.origin.turnId === null
                      ? { modelSelection: steering.modelSelection }
                      : { queuedFrom: { ...steering.origin, turnId: steering.origin.turnId } }),
                  },
                };
              }
            }
            const turnId =
              nextEvent.type === "thread.turn-interrupt-requested" && "turnId" in nextEvent.payload
                ? (nextEvent.payload.turnId ?? undefined)
                : undefined;
            const queueTarget =
              nextEvent.type === "thread.turn-interrupt-requested" && turnId === undefined
                ? command.type === "thread.turn.interrupt"
                  ? yield* outbox.runs.pendingPrompt(command.threadId)
                  : parentTaskStop &&
                      command.type === "run.interrupt" &&
                      "runId" in nextEvent.payload &&
                      nextEvent.payload.runId !== command.runId
                    ? nextEvent.payload.runId
                    : undefined
                : undefined;
            const cancellation =
              queueTarget &&
              (command.type === "run.interrupt" || command.type === "thread.turn.interrupt")
                ? {
                    type: "queued-run.cancel" as const,
                    runId: queueTarget,
                    threadId: command.threadId,
                    commandId: command.commandId,
                  }
                : command.type === "queued-run.cancel" ||
                    (command.type === "run.interrupt" && turnId === undefined)
                  ? command
                  : undefined;
            if (
              nextEvent.type === "thread.turn-interrupt-requested" &&
              stoppedQuestion &&
              !queueTarget
            ) {
              if (
                (command.type === "run.interrupt" || command.type === "thread.turn.interrupt") &&
                command.holdQueue
              )
                yield* outbox.setQueueHeld(command.threadId, true);
              event = {
                ...nextEvent,
                payload: {
                  ...nextEvent.payload,
                  runId: stoppedQuestion.id,
                  turnId: stoppedQuestion.turnId,
                },
              };
            } else if (nextEvent.type === "thread.turn-interrupt-requested" && cancellation) {
              const queuedMessageId = yield* outbox.cancelQueued(
                cancellation,
                nextEvent.occurredAt,
              );
              if (!queuedMessageId)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail:
                    command.type === "run.interrupt"
                      ? "The requested run is no longer the active run."
                      : "The requested run is not queued on this thread.",
                });
              if (
                (command.type === "run.interrupt" || command.type === "thread.turn.interrupt") &&
                command.holdQueue
              )
                yield* outbox.setQueueHeld(cancellation.threadId, true);
              const restoredPendingStart = yield* outbox.runs.latestPendingStart(
                cancellation.threadId,
              );
              event = {
                ...nextEvent,
                payload: {
                  ...nextEvent.payload,
                  runId: cancellation.runId,
                  queuedMessageId,
                  ...(restoredPendingStart ? { restoredPendingStart } : {}),
                },
              };
            } else if (
              nextEvent.type === "thread.turn-interrupt-requested" &&
              (command.type === "thread.turn.interrupt" || command.type === "run.interrupt")
            ) {
              // Resolve legacy Stop requests too. A session-only stop still
              // targets background work even when no attempt is running.
              const activeRunId = yield* outbox.runs.activeRunId(command.threadId, turnId);
              if (command.type === "run.interrupt" && command.runId !== activeRunId) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The requested run is no longer the active run.",
                });
              }
              if (command.holdQueue) {
                if (!turnId || !activeRunId)
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "Holding queued messages requires an active turn.",
                  });
                yield* outbox.setQueueHeld(command.threadId, true);
              }
              if (activeRunId !== undefined && command.type === "thread.turn.interrupt") {
                event = { ...nextEvent, payload: { ...nextEvent.payload, runId: activeRunId } };
              }
            }
            if (
              nextEvent.type === "thread.session-set" &&
              "session" in nextEvent.payload &&
              command.type === "thread.session.set" &&
              command.session.status === "interrupted" &&
              isNativeResumeProvider(command.session.providerName) &&
              command.session.providerInstanceId &&
              command.completedTurnId &&
              nextCommandReadModel.threads.find((t) => t.id === command.threadId)?.session
                ?.activeTurnId === command.completedTurnId
            ) {
              const nativeResumeRunId = yield* outbox.preparations.markInterrupted(
                command.threadId,
                command.session.providerInstanceId,
                command.completedTurnId,
              );
              if (nativeResumeRunId) {
                yield* outbox.setQueueHeld(command.threadId, true);
                event = {
                  ...nextEvent,
                  payload: { ...nextEvent.payload, nativeResumeRunId, holdQueue: true },
                };
              }
            }
            // The provider can report an error before acknowledging sendTurn.
            // Persist the decision before projecting the end of the turn, and
            // include it in the event so clients need no error-text heuristics.
            if (
              nextEvent.type === "thread.session-set" &&
              (command.type === "thread.session.set" || command.type === "prepared-run.fail") &&
              command.session.status === "error" &&
              (yield* outbox.setQueueHeld(command.threadId, true))
            ) {
              event = { ...nextEvent, payload: { ...nextEvent.payload, holdQueue: true } };
            }
            // A cancelled or failed first turn can leave an uncreated checkout.
            // Carry its strategy to the next runnable message, never its text.
            if (
              event.type === "thread.turn-start-requested" &&
              "messageId" in event.payload &&
              "threadId" in event.payload &&
              !("deferredLaunch" in event.payload) &&
              !("queueAfterActive" in event.payload) &&
              command.type !== "prepared-run.retry"
            ) {
              const threadId = event.payload.threadId;
              const path = nextCommandReadModel.threads.find(
                (t) => t.id === threadId,
              )?.worktreePath;
              if (path) {
                const previous = yield* outbox.preparations.unfinishedLaunch(threadId, path);
                if (previous) {
                  const request = yield* turnRequest(previous.sequence, threadId, previous.runId);
                  if (!request?.deferredLaunch)
                    return yield* new OrchestrationCommandInvariantError({
                      commandType: command.type,
                      detail: "The original workspace launch is unavailable.",
                    });
                  event = {
                    ...event,
                    payload: {
                      ...event.payload,
                      deferredLaunch: { ...request.deferredLaunch, continueFrom: previous.phase },
                    },
                  };
                }
              }
            }
            // Stamp after V2 has expanded the command into all of its events.
            const savedEvent = yield* eventStore.append(
              origin ? { ...event, metadata: { ...event.metadata, origin } } : event,
            );
            nextCommandReadModel = yield* projectEvent(nextCommandReadModel, savedEvent);
            const cleanup = yield* projectionPipeline.projectEventDeferred(savedEvent);
            attachmentCleanups.push(cleanup);
            if (
              savedEvent.type === "thread.turn-start-requested" &&
              savedEvent.payload.releasedRunId === undefined
            ) {
              const thread = nextCommandReadModel.threads.find(
                (candidate) => candidate.id === savedEvent.payload.threadId,
              );
              if (!thread)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "Turn request has no thread.",
                });
              const pending = yield* outbox.handoffs.pending(thread.id);
              if (
                pending &&
                pending.target !==
                  (savedEvent.payload.modelSelection ?? thread.modelSelection).instanceId
              ) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The selected provider changed. Refresh the thread before sending.",
                });
              }
              if (command.type === "run.resume")
                yield* outbox.setQueueHeld(command.threadId, false);
              yield* outbox.runs.enqueue(
                savedEvent,
                thread.modelSelection,
                pending ? undefined : thread.session?.providerInstanceId,
              );
            }
            if (
              command.type === "prepared-run.retry" &&
              savedEvent.type === "thread.turn-start-requested"
            ) {
              yield* outbox.preparations.retry(command, savedEvent);
              yield* outbox.setQueueHeld(command.threadId, false);
            }
            const forkSource =
              savedEvent.type !== "thread.created"
                ? undefined
                : savedEvent.payload.sideChatOf
                  ? { sideChatOf: savedEvent.payload.sideChatOf }
                  : savedEvent.payload.forkedFrom;
            if (savedEvent.type === "thread.created" && forkSource) {
              if (!forkHistory)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "The fork has no source history.",
                });
              yield* outbox.handoffs.saveFork(
                savedEvent.payload.threadId,
                forkSource,
                forkHistory,
                savedEvent.eventId,
                savedEvent.payload.modelSelection.instanceId,
              );
            }
            yield* outbox.record(savedEvent, command);
            yield* notices.record(savedEvent);
            if (
              command.type === "thread.user-input.respond" &&
              savedEvent.type === "thread.user-input-response-requested" &&
              savedEvent.payload.asMessage
            ) {
              const recovered = yield* answerRecovered(
                sql,
                outbox.runs,
                nextCommandReadModel.threads.find((t) => t.id === command.threadId),
                command,
                savedEvent,
              );
              if (!recovered)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "This question is no longer pending.",
                });
              events.push(...recovered);
            }
            if (savedEvent.type === "thread.session-set" && savedEvent.payload.backgroundWake) {
              const thread = nextCommandReadModel.threads.find(
                (t) => t.id === savedEvent.payload.threadId,
              );
              if (!thread)
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "Missing provider wake thread.",
                });
              yield* outbox.runs.startWake(
                savedEvent,
                thread.modelSelection,
                thread.interactionMode,
              );
            }
            yield* outbox.runs.project(savedEvent);
            committedEvents.push(savedEvent);
          }

          const lastSavedEvent = committedEvents.at(-1) ?? null;
          if (lastSavedEvent === null) {
            return yield* new OrchestrationCommandInvariantError({
              commandType: command.type,
              detail: "Command produced no events.",
            });
          }

          yield* accept(lastSavedEvent.occurredAt, lastSavedEvent.sequence);

          return {
            committedEvents,
            attachmentCleanups,
            lastSequence: lastSavedEvent.sequence,
            nextCommandReadModel,
          } as const;
        }),
      )
      .pipe(
        Effect.catchTag("SqlError", (sqlError) =>
          Effect.fail(toPersistenceSqlError("EventSink.writeWithEffects:transaction")(sqlError)),
        ),
      );
  });
  return {
    writeWithEffects,
    getRunById: outbox.runs.getById,
    forkHistory: (threadId: ThreadId, turnId: TurnId | null) =>
      outbox.handoffs
        .forkHistory(threadId, turnId)
        .pipe(Effect.mapError(toPersistenceSqlError("EventSink.forkHistory"))),
    promotion: (
      command: Extract<OrchestrationCommand, { type: "queued-message.promote-to-steer" }>,
    ) =>
      outbox.steering
        .promotion(command)
        .pipe(Effect.mapError(toPersistenceSqlError("EventSink.promotion"))),
    shouldPark: (threadId: ThreadId, runId: RunId) =>
      outbox.steering
        .starting(threadId, runId)
        .pipe(Effect.map(Boolean), Effect.mapError(toPersistenceSqlError("EventSink.shouldPark"))),
    preparationRequest: Effect.fn("EventSink.preparationRequest")(function* (
      command: Extract<OrchestrationCommand, { type: "prepared-run.retry" | "run.resume" }>,
    ) {
      const sequence = yield* (
        command.type === "run.resume"
          ? outbox.preparations.resumeSequence(command)
          : outbox.preparations.originalSequence(command)
      ).pipe(Effect.mapError(toPersistenceSqlError("EventSink.preparationRequest")));
      if (sequence === undefined) return;
      return yield* turnRequest(sequence, command.threadId, command.runId);
    }),
    waitingMessage: (command: OrchestrationV2QueuedRunEdit) =>
      waitingMessage(command).pipe(
        Effect.mapError(toPersistenceSqlError("EventSink.waitingMessage")),
      ),
    threadControl: (threadId: ThreadId) =>
      outbox.runs
        .threadControl(threadId)
        .pipe(Effect.mapError(toPersistenceSqlError("EventSink.threadControl"))),
  };
});
