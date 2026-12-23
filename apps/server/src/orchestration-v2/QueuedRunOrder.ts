import { RunId, type OrchestrationEvent, type ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type TurnStart = Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>;

// The release has its own event sequence. Keep the original run identity
// so history, cancellation and provider acknowledgements all refer to it.
export function runIdForTurn(event: TurnStart): RunId {
  return event.payload.releasedRunId ?? RunId.make(event.eventId);
}

export const makeQueuedRunOrder = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Recheck in the release transaction. A pending immediate send or a
  // previously released request may still be preparing its session.
  return Effect.fn("QueuedRunOrder.next")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ runId: RunId; sequence: number }>`
      SELECT w.effect_id AS "runId", w.event_sequence AS sequence
      FROM orchestration_v2_effect_outbox w
      WHERE w.thread_id=${threadId} AND w.status='pending' AND w.effect_type='provider-turn.wait'
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
          WHERE r.thread_id=${threadId} AND r.status IN ('starting','running'))
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox p
          WHERE p.thread_id=${threadId} AND p.status='pending' AND p.effect_type='provider-turn.start')
        AND NOT EXISTS (SELECT 1 FROM projection_thread_sessions s
          WHERE s.thread_id=${threadId} AND s.status IN ('running','starting'))
      ORDER BY w.event_sequence LIMIT 1`;
    return row;
  });
});
