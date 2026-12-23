import type { OrchestrationEvent } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type TurnStart = Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>;

// Use the committed event as the effect payload. This keeps credentials, messages
// and attachment bodies out of the queue and preserves the original provider choice.
export const makeEffectOutbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const record = Effect.fn("EffectOutbox.record")(function* (event: OrchestrationEvent) {
    switch (event.type) {
      case "thread.turn-start-requested":
        yield* sql`
          INSERT INTO orchestration_v2_effect_outbox
            (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
          VALUES (${event.eventId},${event.sequence},${event.commandId ?? event.eventId},${event.payload.threadId},
          'provider-turn.start',json_object('eventSequence',${event.sequence}),'pending',${event.occurredAt},${event.occurredAt},${event.occurredAt})
        `;
        return;
      case "thread.archived":
      case "thread.deleted":
      case "thread.reverted":
      case "thread.session-stop-requested":
      case "thread.turn-interrupt-requested":
        // An interrupt targeting a concrete running turn must not cancel a later message.
        if (event.type === "thread.turn-interrupt-requested" && event.payload.turnId !== undefined)
          return;
        yield* sql`
          UPDATE orchestration_v2_effect_outbox
          SET status='cancelled',updated_at=${event.occurredAt},completed_at=${event.occurredAt}
          WHERE thread_id=${event.payload.threadId} AND status='pending' AND effect_type='provider-turn.start'
        `;
    }
  });
  const pending = (after: number, through: number) => sql<{
    event_sequence: number;
    effect_id: string;
  }>`
    SELECT event_sequence,effect_id FROM orchestration_v2_effect_outbox
    WHERE status='pending' AND effect_type='provider-turn.start' AND event_sequence>${after} AND event_sequence<=${through}
    ORDER BY event_sequence LIMIT 128
  `;
  const isPending = (event: TurnStart) =>
    sql`
    SELECT 1 FROM orchestration_v2_effect_outbox
    WHERE effect_id=${event.eventId} AND event_sequence=${event.sequence} AND status='pending'
  `.pipe(Effect.map((rows) => rows.length === 1));

  // Only one consumer may cross the external send boundary. An interrupted
  // send has an unknown outcome, so never replay a running effect blindly.
  const claim = (event: TurnStart) =>
    sql`
    UPDATE orchestration_v2_effect_outbox
    SET status='running',attempt_count=attempt_count+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE effect_id=${event.eventId} AND event_sequence=${event.sequence}
      AND thread_id=${event.payload.threadId} AND status='pending' AND effect_type='provider-turn.start'
    RETURNING effect_id
  `.pipe(Effect.map((rows) => rows.length === 1));
  const finish = (
    event: TurnStart,
    status: "succeeded" | "failed" | "cancelled",
    expected: "running" | "pending",
  ) =>
    sql`
    UPDATE orchestration_v2_effect_outbox
    SET status=${status},updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE effect_id=${event.eventId} AND status=${expected}
  `.pipe(Effect.asVoid);
  return { record, pending, isPending, claim, finish };
});
