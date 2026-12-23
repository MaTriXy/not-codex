import type { OrchestrationEvent, ThreadId, TurnId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { makeRunProjection } from "./RunProjection.ts";

type Message = Extract<OrchestrationEvent, { type: "thread.message-sent" }>;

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
    const [row] = yield* sql<{ nativeThreadId: string | null }>`
      SELECT json_extract(a.payload_json,'$.nativeThreadId') AS "nativeThreadId"
      FROM orchestration_v2_effect_outbox e
      JOIN projection_threads t ON t.thread_id=e.thread_id
      JOIN projection_projects p ON p.project_id=t.project_id
      JOIN projection_thread_sessions s ON s.thread_id=t.thread_id
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=e.effect_id
      WHERE e.effect_id=${id} AND e.thread_id=${threadId} AND a.status='running' AND a.provider_turn_id=${turnId}
        AND s.provider_name='codex' AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL
        AND t.pending_approval_count=0 AND t.pending_user_input_count=0
        AND t.runtime_mode=json_extract(a.payload_json,'$.startedModes.runtimeMode')
        AND t.interaction_mode=json_extract(a.payload_json,'$.startedModes.interactionMode')
        AND COALESCE(t.worktree_path,p.workspace_root)=json_extract(e.payload_json,'$.workspace')`;
    if (!row) return;
    const run = yield* runs.getById(id);
    if (run) return { id, modelSelection: run.modelSelection, nativeThreadId: row.nativeThreadId };
  });
  const record = (event: Message) => sql`
    INSERT INTO orchestration_v2_effect_outbox
      (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
    VALUES (${event.eventId},${event.sequence},${event.commandId ?? event.eventId},${event.payload.threadId},
      'provider-turn.steer',json_object('runId',${event.payload.steerTargetRunId ?? null},'turnId',${event.payload.turnId},'messageId',${event.payload.messageId}),
      'pending',${event.occurredAt},${event.occurredAt},${event.occurredAt})`;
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
        const active = yield* target(threadId, turnId);
        if (!active || active.id !== steerTargetRunId || !turnId) return null;
        return { ...active, turnId };
      }),
    );
  return { target, record, claim, finish };
});
