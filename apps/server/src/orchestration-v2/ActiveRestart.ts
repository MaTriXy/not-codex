import {
  EventId,
  ThreadMessageSentPayload,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationThread,
  type MessageId,
  type OrchestrationThreadActivity,
  type RunId,
  type ThreadId,
  type TurnId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { toPersistenceDecodeError } from "../persistence/Errors.ts";
import { isHandoffCommand } from "../provider/HandoffHistory.ts";
import type { makeRunProjection } from "./RunProjection.ts";

type Message = Extract<OrchestrationEvent, { type: "thread.message-sent" }>;
const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadMessageSentPayload));

export function restartFailureActivity(
  id: EventId,
  messageId: MessageId,
  createdAt: string,
  detail: string,
): OrchestrationThreadActivity {
  return {
    id: EventId.make(id + "-restart-failed"),
    kind: "provider.turn.restart.failed",
    tone: "error",
    turnId: null,
    summary: "Could not restart the active turn",
    payload: { detail, messageId },
    createdAt,
  };
}

export const makeSupersededTurnLookup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("ActiveRestart.isSuperseded")(function* (threadId: ThreadId, turnId: TurnId) {
    return (
      (yield* sql`SELECT 1 FROM orchestration_v2_projection_run_attempts
      WHERE thread_id=${threadId} AND provider_turn_id=${turnId} AND status='superseded' LIMIT 1`)
        .length > 0
    );
  });
});

// The interrupt and the replacement send have distinct claims. Only the
// terminal event for the bound attempt can commit the replacement start.
export const makeActiveRestart = Effect.fn("ActiveRestart.make")(function* (
  runs: Effect.Success<typeof makeRunProjection>,
) {
  const sql = yield* SqlClient.SqlClient;
  const isSuperseded = yield* makeSupersededTurnLookup;
  const pending = (threadId: ThreadId) => sql`
    SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
    AND effect_type='provider-turn.restart' AND status IN ('pending','running') LIMIT 1`;

  const target = Effect.fn("ActiveRestart.target")(function* (
    threadId: ThreadId,
    runId: RunId,
    turnId: TurnId,
  ) {
    if ((yield* runs.activeRunId(threadId, turnId)) !== runId) return;
    const [row] = yield* sql<{ ordinal: number; nativeThreadId: string | null }>`
      SELECT a.attempt_ordinal AS ordinal, json_extract(a.payload_json,'$.nativeThreadId') AS "nativeThreadId"
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
        AND a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id AND e.status='succeeded'
      JOIN projection_threads t ON t.thread_id=r.thread_id
      JOIN projection_projects p ON p.project_id=t.project_id
      WHERE r.run_id=${runId} AND t.thread_id=${threadId} AND t.archived_at IS NULL
        AND t.deleted_at IS NULL AND p.deleted_at IS NULL
        AND COALESCE(t.worktree_path,p.workspace_root)=json_extract(e.payload_json,'$.workspace')
        AND t.pending_approval_count=0 AND t.pending_user_input_count=0
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox other
          WHERE other.thread_id=r.thread_id AND other.status IN ('pending','running')
            AND other.effect_type IN ('provider-turn.start','provider-turn.steer'))`;
    return row;
  });

  const validate = Effect.fn("ActiveRestart.validate")(function* (
    command: Extract<OrchestrationCommand, { type: "message.dispatch" }>,
    turnId: TurnId | null,
  ) {
    if (command.dispatchMode.type !== "restart_active") return;
    const { threadId, messageId, modelSelection } = command;
    const id =
      "targetRunId" in command.dispatchMode
        ? command.dispatchMode.targetRunId
        : command.dispatchMode.targetTurnId === turnId
          ? yield* runs.activeRunId(threadId, turnId)
          : undefined;
    const run = id ? yield* runs.getById(id) : undefined;
    const sourceProviderInstanceId =
      modelSelection && modelSelection.instanceId !== run?.providerInstanceId
        ? run?.providerInstanceId
        : undefined;
    if (
      !turnId ||
      !id ||
      !run ||
      ("targetTurnId" in command.dispatchMode &&
        command.dispatchMode.sourceProviderInstanceId !== sourceProviderInstanceId) ||
      !(yield* target(threadId, id, turnId)) ||
      (yield* sql`SELECT 1 FROM projection_thread_messages WHERE thread_id=${threadId} AND message_id=${messageId}`)
        .length
    )
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail:
          "The active run, provider or workspace changed. Refresh the thread before restarting.",
      });
    if (sourceProviderInstanceId && isHandoffCommand(command.text))
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "Use a regular message to restart the active run with another provider.",
      });
    return {
      targetRunId: id,
      turnId,
      creationSource: command.creationSource,
      modelSelection,
      ...(sourceProviderInstanceId ? { sourceProviderInstanceId } : {}),
    };
  });
  const record = (event: Message) => sql`
    INSERT INTO orchestration_v2_effect_outbox
      (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
    VALUES (${event.eventId},${event.sequence},${event.commandId ?? event.eventId},${event.payload.threadId},
      'provider-turn.restart',json_object('runId',${event.payload.restart?.targetRunId ?? null},'turnId',${event.payload.restart?.turnId ?? null}),
      'pending',${event.occurredAt},${event.occurredAt},${event.occurredAt})`;

  const claim = (event: Message) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const { threadId, restart } = event.payload;
        if (!restart) return;
        const [row] = yield* sql`UPDATE orchestration_v2_effect_outbox SET status='running',
      attempt_count=attempt_count+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE effect_id=${event.eventId} AND event_sequence=${event.sequence}
        AND status='pending' AND effect_type='provider-turn.restart' RETURNING effect_id`;
        if (!row) return;
        const active = yield* target(threadId, restart.targetRunId, restart.turnId);
        const run = yield* runs.getById(restart.targetRunId);
        return active && run ? { ...active, instanceId: run.providerInstanceId } : null;
      }),
    );

  const fail = (id: EventId, detail: string) => sql`
    UPDATE orchestration_v2_effect_outbox SET status='failed',last_error=${detail},
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE effect_id=${id} AND effect_type='provider-turn.restart' AND status IN ('pending','running') RETURNING effect_id`;

  const terminal = Effect.fn("ActiveRestart.terminal")(function* (
    command: Extract<OrchestrationCommand, { type: "thread.session.set" }>,
    thread: OrchestrationThread,
    base: Omit<OrchestrationEvent, "sequence">,
  ) {
    const { threadId, session, createdAt } = command;
    if (session.status === "running" && session.activeTurnId === thread.session?.activeTurnId)
      return;
    const [row] = yield* sql<{ id: EventId; payload: string; status: string }>`
      SELECT e.effect_id AS id, original.payload_json AS payload,e.status FROM orchestration_v2_effect_outbox e
      JOIN orchestration_events original ON original.sequence=e.event_sequence
      WHERE e.thread_id=${threadId} AND e.effect_type='provider-turn.restart' AND e.status IN ('pending','running')`;
    if (!row) return;
    const message = yield* decodeMessage(row.payload).pipe(
      Effect.mapError(toPersistenceDecodeError("ActiveRestart.terminal")),
    );
    const restart = message.restart;
    if (!restart) return;
    const { targetRunId: runId, turnId, creationSource } = restart;
    const run = yield* runs.getById(runId);
    const active = yield* target(threadId, runId, turnId);
    if (
      !run ||
      !active ||
      (restart.sourceProviderInstanceId !== undefined &&
        (row.status !== "running" ||
          run.providerInstanceId !== restart.sourceProviderInstanceId)) ||
      command.completedTurnId !== turnId ||
      session.status !== "ready" ||
      session.activeTurnId !== null ||
      session.providerName !== thread.session?.providerName ||
      (session.providerInstanceId && session.providerInstanceId !== run.providerInstanceId)
    ) {
      const detail =
        "The original turn did not confirm a safe restart. Check the conversation before resending.";
      yield* fail(row.id, detail);
      const activity = restartFailureActivity(row.id, message.messageId, createdAt, detail);
      return {
        ...base,
        eventId: activity.id,
        causationEventId: row.id,
        type: "thread.activity-appended",
        payload: { threadId, activity },
      } as const;
    }
    yield* sql`UPDATE orchestration_v2_effect_outbox SET status='succeeded',completed_at=${createdAt},updated_at=${createdAt}
      WHERE effect_id=${row.id}`;
    yield* runs.supersede(
      run,
      message.messageId,
      restart.modelSelection ?? run.modelSelection,
      createdAt,
    );
    return {
      ...base,
      eventId: EventId.make(row.id + "-restart-start"),
      causationEventId: row.id,
      type: "thread.turn-start-requested",
      payload: {
        threadId,
        messageId: message.messageId,
        releasedRunId: runId,
        restartAttemptOrdinal: active.ordinal + 1,
        modelSelection: restart.modelSelection ?? run.modelSelection,
        creationSource,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        createdAt,
      },
    } as const;
  });
  return { pending, validate, record, claim, fail, terminal, isSuperseded };
});
