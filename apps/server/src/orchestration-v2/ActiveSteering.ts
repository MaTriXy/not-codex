import * as Clock from "effect/Clock";
import { eligibleGrant } from "../peer/TaskGrant.ts";
import { parentStopped } from "./DelegatedFollowUp.ts";
import { hasOpenQuestion } from "./DelegatedQuestions.ts";
import {
  ChatAttachment,
  type CommandId,
  DelegatedTaskOrigin,
  ModelSelection,
  type MessageId,
  EventId,
  RunId,
  type OrchestrationCommand,
  type OrchestrationV2PromoteQueuedMessage,
  type OrchestrationThread,
  type OrchestrationThreadActivity,
  type OrchestrationEvent,
  type ThreadId,
  type TurnId,
} from "@notcodex/contracts";
import {
  canSteerMessage,
  canSteerWithModel,
  isSteeringProvider,
} from "@notcodex/shared/waitingRuns";
import * as Schema from "effect/Schema";
import { toPersistenceDecodeError } from "../persistence/Errors.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { makeRunProjection } from "./RunProjection.ts";

const decodeDelegation = Schema.decodeUnknownEffect(Schema.fromJsonString(DelegatedTaskOrigin));
const decodeAttachments = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ChatAttachment)),
);
const decodeSelection = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelSelection));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
type Message = Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

export function unconfirmedSteerActivity(input: {
  id: EventId;
  messageId: MessageId;
  turnId: TurnId;
  createdAt: string;
  reason: "ended" | "restart";
}): OrchestrationThreadActivity {
  const { id, turnId, messageId, createdAt, reason } = input;
  return {
    id,
    turnId,
    createdAt,
    tone: "error",
    kind: "provider.turn.steer.unconfirmed",
    summary: "Follow-up delivery was not confirmed",
    payload: {
      messageId,
      detail:
        reason === "restart"
          ? "The server restarted during delivery. Check the conversation before resending the message."
          : "The turn ended before the provider confirmed delivery. Resend the message if needed.",
    },
  };
}

// Steering is a delivery on an existing attempt, never a second run. Its
// outcome must not settle the parent, change queue order or restart a session.
export const makeActiveSteering = Effect.fn("ActiveSteering.make")(function* (
  runs: Effect.Success<typeof makeRunProjection>,
) {
  const sql = yield* SqlClient.SqlClient;
  const target = Effect.fn("ActiveSteering.target")(function* (
    threadId: ThreadId,
    turnId: TurnId | null,
  ) {
    if (!turnId) return;
    const id = yield* runs.activeRunId(threadId, turnId);
    if (!id) return;
    const [row] = yield* sql<{ nativeThreadId: string | null; provider: string }>`
      SELECT s.provider_name AS provider, json_extract(a.payload_json,'$.nativeThreadId') AS "nativeThreadId"
      FROM orchestration_v2_effect_outbox e
      JOIN projection_threads t ON t.thread_id=e.thread_id
      JOIN projection_projects p ON p.project_id=t.project_id
      JOIN projection_thread_sessions s ON s.thread_id=t.thread_id
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=e.effect_id
      WHERE e.effect_id=${id} AND e.thread_id=${threadId} AND a.status='running' AND a.provider_turn_id=${turnId}
        AND NOT EXISTS (SELECT 1 FROM projection_turns ended WHERE ended.thread_id=e.thread_id
          AND ended.turn_id=a.provider_turn_id AND ended.state IN ('interrupted','completed','error'))
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox restart
          WHERE restart.thread_id=e.thread_id AND restart.effect_type='provider-turn.restart' AND restart.status IN ('pending','running'))
        AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
        AND t.pending_approval_count=0 AND t.pending_user_input_count=0
        AND t.runtime_mode=json_extract(a.payload_json,'$.startedModes.runtimeMode')
        AND t.interaction_mode=json_extract(a.payload_json,'$.startedModes.interactionMode')
        AND COALESCE(t.worktree_path,p.workspace_root)=json_extract(e.payload_json,'$.workspace')`;
    if (!row || !isSteeringProvider(row.provider)) return;
    const run = yield* runs.getById(id);
    if (run)
      return {
        id,
        provider: row.provider,
        modelSelection: run.modelSelection,
        nativeThreadId: row.nativeThreadId,
      };
  });
  // The session event and provider acknowledgement can arrive in either
  // order. Only a named run can accept a follow-up before both have arrived.
  const starting = Effect.fn("ActiveSteering.starting")(function* (threadId: ThreadId, id: RunId) {
    const [row] = yield* sql<{ provider: string }>`
      SELECT CASE WHEN s.provider_instance_id=r.provider_instance_id THEN s.provider_name ELSE r.provider_instance_id END AS provider FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id
      JOIN projection_threads t ON t.thread_id=r.thread_id
      JOIN projection_projects p ON p.project_id=t.project_id
      LEFT JOIN projection_thread_sessions s ON s.thread_id=r.thread_id
      WHERE r.thread_id=${threadId} AND r.run_id=${id} AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
        AND (r.provider_instance_id IN ('codex','claudeAgent') OR (s.provider_name IN ('codex','claudeAgent') AND s.provider_instance_id=r.provider_instance_id))
        AND (r.status IN ('preparing','starting') OR (r.status='running' AND s.active_turn_id IS NULL))
        AND t.pending_approval_count=0 AND t.pending_user_input_count=0
        AND COALESCE(t.worktree_path,p.workspace_root)=json_extract(e.payload_json,'$.workspace')`;
    const run = row ? yield* runs.getById(id) : undefined;
    return row && run
      ? { id, provider: row.provider, modelSelection: run.modelSelection }
      : undefined;
  });

  const ready = (threadId: ThreadId) => sql<{ queuedRunId: RunId; targetRunId: RunId }>`
    SELECT w.run_id AS "queuedRunId",r.run_id AS "targetRunId"
    FROM orchestration_v2_effect_outbox e
    JOIN orchestration_v2_projection_runs w ON w.run_id=e.effect_id AND w.status='queued'
    JOIN orchestration_v2_projection_runs r ON r.run_id=json_extract(w.payload_json,'$.steerWhenReadyRunId') AND r.thread_id=w.thread_id
    JOIN projection_thread_sessions s ON s.thread_id=r.thread_id
    WHERE e.thread_id=${threadId} AND e.status='pending' AND e.effect_type='provider-turn.wait'
      AND r.status='running' AND s.status='running' AND s.active_turn_id IS NOT NULL
      AND COALESCE(json_extract(w.payload_json,'$.queueHeld'),0)=0
    ORDER BY COALESCE(json_extract(e.payload_json,'$.queuePosition'),e.event_sequence)`;

  // Read the current projection so edits and restarts cannot resurrect the
  // original prompt. Recheck eligibility inside the command transaction.
  const promotion = Effect.fn("ActiveSteering.promotion")(function* (
    command: OrchestrationV2PromoteQueuedMessage,
  ) {
    const { threadId, queuedRunId: runId } = command;
    const [row] = yield* sql<{
      messageId: MessageId;
      turnId: TurnId;
      createdAt: string;
      text: string;
      attachments: string | null;
    }>`
      SELECT m.message_id AS "messageId",s.active_turn_id AS "turnId",m.created_at AS "createdAt",m.text,m.attachments_json AS attachments
      FROM orchestration_v2_projection_runs w
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=w.run_id
      JOIN projection_threads t ON t.thread_id=w.thread_id
      JOIN projection_projects p ON p.project_id=t.project_id
      JOIN projection_thread_sessions s ON s.thread_id=w.thread_id
      JOIN projection_thread_messages m ON m.thread_id=w.thread_id AND m.message_id=json_extract(w.payload_json,'$.userMessageId')
      WHERE w.thread_id=${threadId} AND w.run_id=${runId} AND w.status='queued' AND m.role='user' AND m.turn_id IS NULL
        AND s.active_turn_id IS NOT NULL AND e.status='pending' AND e.effect_type='provider-turn.wait'
        AND COALESCE(t.worktree_path,p.workspace_root)=json_extract(e.payload_json,'$.workspace')
        AND (${command.unattended ? 1 : 0}=0 OR json_extract(w.payload_json,'$.steerWhenReadyRunId')=${"targetRunId" in command ? command.targetRunId : null})
        AND COALESCE(json_extract(w.payload_json,'$.queueHeld'),0)=0`;
    if (!row || (yield* runs.threadControl(threadId))?.hasMaintenanceTurn) return;
    const active = yield* target(threadId, row.turnId);
    if (
      !active ||
      ("targetRunId" in command
        ? active.id !== command.targetRunId
        : row.turnId !== command.targetTurnId)
    )
      return;
    const waiting = yield* runs.getById(runId);
    if (
      !waiting ||
      waiting.freshContext ||
      !canSteerWithModel(active.provider, active.modelSelection, waiting.modelSelection)
    )
      return;
    const attachments = yield* decodeAttachments(row.attachments ?? "[]").pipe(
      Effect.mapError(toPersistenceDecodeError("ActiveSteering.attachments")),
    );
    if (!canSteerMessage(active.provider, row.text, attachments.length > 0)) return;
    return {
      ...row,
      attachments,
      threadId,
      role: "user" as const,
      streaming: false,
      updatedAt: row.createdAt,
      steerTargetRunId: active.id,
      promotedRunId: runId,
      steerModelSelection: waiting.modelSelection,
      ...(command.unattended ? { unattendedPromotion: true } : {}),
    };
  });
  const record = (event: Message, command?: OrchestrationCommand) => sql`
    INSERT INTO orchestration_v2_effect_outbox
      (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
    VALUES (${event.eventId},${event.sequence},${event.commandId ?? event.eventId},${event.payload.threadId},
      'provider-turn.steer',json_object('runId',${event.payload.steerTargetRunId ?? null},'turnId',${event.payload.turnId},'messageId',${event.payload.messageId},
      'creationSource',${command?.type === "message.dispatch" ? command.creationSource : null},
      'promotedRunId',${event.payload.promotedRunId ?? null}),
      'pending',${event.occurredAt},${event.occurredAt},${event.occurredAt})`;
  // A successful turn/steer reply may arrive just before the terminal
  // notification reaches the sink, while the reactor is still finishing its
  // outbox row. The runtime includes only accepted IDs with no userMessage.
  const recoverUnread = Effect.fn("ActiveSteering.recoverUnread")(function* (
    command: Extract<OrchestrationCommand, { type: "thread.session.set" }>,
    thread: OrchestrationThread,
    base: Omit<OrchestrationEvent, "sequence">,
  ) {
    const events: Array<Omit<OrchestrationEvent, "sequence">> = [];
    const { threadId, session } = command;
    // Persist only explicit provider acknowledgements for this attempt.
    // RPC acceptance or an older CLI omitting unread IDs proves nothing.
    if (
      command.readSteerIds?.length &&
      command.completedTurnId &&
      thread.session?.activeTurnId === command.completedTurnId &&
      thread.session.providerName === session.providerName &&
      thread.session.providerInstanceId === session.providerInstanceId
    ) {
      yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json=json_set(payload_json,'$.read',1)
        WHERE thread_id=${threadId} AND effect_type='provider-turn.steer' AND status IN ('running','succeeded')
          AND json_extract(payload_json,'$.turnId')=${command.completedTurnId}
          AND json_extract(payload_json,'$.messageId') IN (SELECT value FROM json_each(${encodeIds(command.readSteerIds)}))`;
    }
    // Completion can commit before an offered notification reaches the adapter.
    // Only pending rows are known to be unsent without a provider receipt.
    const unreadSteers =
      command.unreadSteers ??
      (command.completedTurnId && session.status === "ready"
        ? { turnId: command.completedTurnId, completed: true, messageIds: [] }
        : undefined);
    if (
      !unreadSteers ||
      (session.status !== "ready" && session.status !== "error") ||
      !isSteeringProvider(session.providerName) ||
      session.providerName !== thread.session?.providerName ||
      session.activeTurnId !== null ||
      (session.providerInstanceId &&
        session.providerInstanceId !== thread.session?.providerInstanceId)
    )
      return events;
    const { turnId, messageIds } = unreadSteers;
    // Completion usually has no follow-ups. Check only the indexed pending
    // rows before looking up the run and joining its message history.
    const recoverPending =
      session.providerName === "claudeAgent" && !!command.unreadSteers && unreadSteers.completed;
    if (!messageIds.length) {
      if (!unreadSteers.completed) return events;
      const [pending] = yield* sql`SELECT 1 FROM orchestration_v2_effect_outbox
        WHERE thread_id=${threadId} AND status='pending' AND effect_type='provider-turn.steer'
          AND (${recoverPending ? 1 : 0}=1 OR json_extract(payload_json,'$.creationSource') IN ('delegated_completion','delegation')) LIMIT 1`;
      if (!pending) return events;
    }
    const active =
      unreadSteers.completed && session.status === "ready"
        ? yield* target(threadId, turnId)
        : undefined;
    const runId = active?.id ?? (yield* runs.activeRunId(threadId, turnId));
    if (!runId) return events;
    const rows = yield* sql<{
      id: string;
      messageId: MessageId;
      createdAt: string;
      text: string;
      attachments: string | null;
      selection: string | null;
      creationSource: "web" | "mobile" | "delegated_completion" | "delegation" | null;
      commandId: CommandId;
      delegation: string | null;
      stopped: number;
      beforeRunId: RunId | null;
      questionIds: string | null;
    }>`WITH unread AS (
      SELECT e.effect_id AS id, m.message_id AS "messageId",m.created_at AS "createdAt",m.text,m.attachments_json AS attachments,
        delivery.command_id AS commandId,
        json_extract(delivery.metadata_json,'$.delegatedTask') AS delegation,
        CASE WHEN json_extract(delivery.metadata_json,'$.delegatedTask') IS NOT NULL THEN
          EXISTS(SELECT 1 FROM orchestration_events e WHERE e.event_id=delivery.event_id AND ${parentStopped(sql)}) WHEN peer.task_id IS NOT NULL THEN peer.detached=1 OR
          EXISTS(SELECT 1 FROM peer_task_stops s WHERE s.client_id=peer.client_id AND s.task_id IN (peer.task_id,peer.live_owner_task)) OR
          NOT EXISTS(SELECT 1 ${eligibleGrant(sql, yield* Clock.currentTimeMillis)} AND c.id=peer.client_id)
          ELSE 0 END AS stopped,
        json_extract(delivery.payload_json,'$.steerModelSelection') AS selection,
        json_extract(delivery.metadata_json,'$.delegatedCompletion.questionIds') AS "questionIds",
        COALESCE(json_extract(e.payload_json,'$.creationSource'),json_extract(original.payload_json,'$.creationSource')) AS "creationSource",
        COALESCE(json_extract(q.payload_json,'$.queuePosition'),q.event_sequence,e.event_sequence) AS position
      FROM orchestration_v2_effect_outbox e
      LEFT JOIN orchestration_events delivery ON delivery.sequence=e.event_sequence
      JOIN projection_thread_messages m ON m.thread_id=e.thread_id AND m.message_id=json_extract(e.payload_json,'$.messageId')
      LEFT JOIN peer_received_tasks peer ON peer.thread_id=m.thread_id AND peer.message_id=m.message_id
      LEFT JOIN orchestration_v2_effect_outbox q ON q.effect_id=json_extract(e.payload_json,'$.promotedRunId') AND q.thread_id=e.thread_id
      LEFT JOIN orchestration_events original ON original.sequence=q.event_sequence
      WHERE e.thread_id=${threadId} AND e.effect_type='provider-turn.steer' AND e.status IN ('pending','running','succeeded')
        AND json_extract(e.payload_json,'$.runId')=${runId} AND json_extract(e.payload_json,'$.turnId')=${turnId}
        AND m.role='user' AND m.turn_id=${turnId} AND (
          (e.status='pending' AND (${recoverPending ? 1 : 0}=1 OR
            (${unreadSteers.completed ? 1 : 0}=1 AND json_extract(e.payload_json,'$.creationSource') IN ('delegated_completion','delegation'))))
          OR (e.status!='pending' AND m.message_id IN (SELECT value FROM json_each(${encodeIds(messageIds)})))
        )
    )
    SELECT unread.*, (SELECT w.effect_id FROM orchestration_v2_effect_outbox w
      WHERE w.thread_id=${threadId} AND w.status='pending' AND w.effect_type='provider-turn.wait'
        AND COALESCE(json_extract(w.payload_json,'$.queuePosition'),w.event_sequence)>unread.position
      ORDER BY COALESCE(json_extract(w.payload_json,'$.queuePosition'),w.event_sequence) LIMIT 1) AS "beforeRunId"
    FROM unread ORDER BY position`;
    const restored = new Set<MessageId>();
    for (const row of rows) {
      if (restored.has(row.messageId)) continue;
      restored.add(row.messageId);
      // Bind the recovery to the original delivery and commit all changes
      // alongside session completion. Restart sees either the whole queue or none.
      const event = (kind: string) => ({
        ...base,
        eventId: EventId.make(row.id + "-unread-" + kind),
        causationEventId: EventId.make(row.id),
      });
      yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json=json_set(payload_json,'$.unread',1),
        status=CASE WHEN status='pending' THEN 'cancelled' ELSE status END,
        completed_at=CASE WHEN status='pending' THEN ${command.createdAt} ELSE completed_at END
        WHERE effect_id=${row.id}`;
      // Rebuild an unread question from live records. Never queue an old
      // prompt after an answer, cancellation or replacement.
      if (row.questionIds) {
        if (active) {
          yield* sql`UPDATE orchestration_v2_task_questions SET delivery='pending'
          WHERE question_id IN (SELECT value FROM json_each(${row.questionIds})) AND answer_event_id IS NULL`;
          yield* sql`UPDATE peer_outgoing_questions SET delivery='pending'
          WHERE question_id IN (SELECT value FROM json_each(${row.questionIds}))`;
        }
        continue;
      }
      // Stop wins even if the provider races it with a normal completion. A
      // changed destination or a failed turn also needs a user decision.
      if (!active || row.stopped) {
        const notice = event("notice");
        events.push({
          ...notice,
          type: "thread.activity-appended",
          payload: {
            threadId,
            activity: unconfirmedSteerActivity({
              id: notice.eventId,
              turnId,
              messageId: row.messageId,
              createdAt: command.createdAt,
              reason: "ended",
            }),
          },
        });
        continue;
      }
      const attachments = yield* decodeAttachments(row.attachments ?? "[]").pipe(
        Effect.mapError(toPersistenceDecodeError("ActiveSteering.recoverUnread")),
      );
      const request = event("request");
      yield* sql`UPDATE peer_received_tasks SET run_id=${request.eventId},delivery='queued',
        live_owner_task=NULL,receipt_event_id=${request.eventId}
        WHERE thread_id=${threadId} AND message_id=${row.messageId} AND detached=0`;
      // Reuse the send receipt when the provider returns the instruction
      // unread. The new run now owns its own result, Stop and notification.
      const delegatedTask = row.delegation
        ? yield* decodeDelegation(row.delegation).pipe(
            Effect.mapError(toPersistenceDecodeError("ActiveSteering.delegation")),
          )
        : undefined;
      const shared = {
        threadId,
        messageId: row.messageId,
        queueAfterActive: true as const,
        createdAt: row.createdAt,
      };
      events.push(
        {
          ...event("message"),
          type: "thread.message-sent",
          payload: {
            ...shared,
            role: "user",
            text: row.text,
            attachments,
            turnId: null,
            streaming: false,
            updatedAt: command.createdAt,
          },
        },
        {
          ...request,
          ...(delegatedTask
            ? { commandId: row.commandId, metadata: { ...request.metadata, delegatedTask } }
            : {}),
          type: "thread.turn-start-requested",
          payload: {
            ...shared,
            modelSelection: row.selection
              ? yield* decodeSelection(row.selection).pipe(
                  Effect.mapError(toPersistenceDecodeError("ActiveSteering.modelSelection")),
                )
              : active.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            ...(row.creationSource ? { creationSource: row.creationSource } : {}),
          },
        },
      );
      if (row.beforeRunId)
        events.push({
          ...event("move"),
          type: "thread.meta-updated",
          payload: {
            threadId,
            queueMove: { runId: RunId.make(request.eventId), beforeRunId: row.beforeRunId },
            updatedAt: command.createdAt,
          },
        });
    }
    return events;
  });
  const finish = (event: Message, error?: string) => sql`
    UPDATE orchestration_v2_effect_outbox SET status=${error === undefined ? "succeeded" : "failed"},
      last_error=${error ?? null},updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE effect_id=${event.eventId} AND event_sequence=${event.sequence} AND effect_type='provider-turn.steer' AND status='running'`;
  const claim = (event: Message) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { threadId, turnId, steerTargetRunId } = event.payload;
        const [row] = yield* sql`
      UPDATE orchestration_v2_effect_outbox SET status='running',attempt_count=attempt_count+1,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE effect_id=${event.eventId} AND event_sequence=${event.sequence} AND effect_type='provider-turn.steer'
        AND status='pending' AND thread_id=${threadId} RETURNING effect_id`;
        if (!row) return;
        const ids = event.metadata.delegatedCompletion?.questionIds;
        if (ids && !(yield* hasOpenQuestion(sql, ids))) {
          yield* sql`UPDATE orchestration_v2_effect_outbox SET status='cancelled',completed_at=updated_at WHERE effect_id=${event.eventId}`;
          return;
        }
        const active = yield* target(threadId, turnId);
        if (!active || active.id !== steerTargetRunId || !turnId) return null;
        const selection = event.payload.steerModelSelection ?? active.modelSelection;
        if (!canSteerWithModel(active.provider, active.modelSelection, selection)) return null;
        return { ...active, modelSelection: selection, turnId };
      }),
    );
  return { recoverUnread, starting, ready, promotion, target, record, claim, finish };
});
