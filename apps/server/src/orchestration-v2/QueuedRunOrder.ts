import { stillDelegated, parentStopped } from "./DelegatedFollowUp.ts";
import { moveWaitingRun } from "@notcodex/shared/waitingRuns";
import {
  type OrchestrationV2QueuedRunReorder,
  RunId,
  type OrchestrationEvent,
  type ThreadId,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type TurnStart = Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }>;

// The release has its own event sequence. Keep the original run identity
// so history, cancellation and provider acknowledgements all refer to it.
export function runIdForTurn(event: TurnStart): RunId {
  return event.payload.releasedRunId ?? RunId.make(event.eventId);
}

const encodeChanges = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: RunId, position: Schema.Int }))),
);
export const makeQueuedRunOrder = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Recheck in the release transaction. A pending immediate send or a
  // previously released request may still be preparing its session.
  const nextWaiting = Effect.fn("QueuedRunOrder.next")(function* (
    threadId: ThreadId,
    includeHeld = false,
  ) {
    const [row] = yield* sql<{ runId: RunId; sequence: number }>`
      SELECT w.effect_id AS "runId", w.event_sequence AS sequence
      FROM orchestration_v2_effect_outbox w
      JOIN orchestration_v2_projection_runs waiting ON waiting.run_id=w.effect_id AND waiting.thread_id=w.thread_id AND waiting.status='queued'
      WHERE w.thread_id=${threadId} AND w.status='pending' AND w.effect_type='provider-turn.wait'
        AND (${includeHeld ? 1 : 0}=1 OR COALESCE(json_extract(waiting.payload_json,'$.queueHeld'),0)=0)
        -- A parent Stop can commit before the cancellation reactor runs.
        -- Never release its pending send in that interval or during recovery.
        AND NOT EXISTS (SELECT 1 FROM orchestration_events e WHERE e.event_id=w.effect_id
          AND e.command_id GLOB 'delegate-*' AND ${stillDelegated(sql)} AND ${parentStopped(sql)})
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
          WHERE r.thread_id=${threadId} AND r.status IN ('preparing','starting','running'))
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox p
          WHERE p.thread_id=${threadId} AND p.status='pending' AND p.effect_type='provider-turn.start')
        AND NOT EXISTS (SELECT 1 FROM projection_thread_sessions s
          WHERE s.thread_id=${threadId} AND s.status IN ('running','starting'))
      ORDER BY COALESCE(json_extract(w.payload_json,'$.queuePosition'),w.event_sequence) LIMIT 1`;
    return row;
  });
  // Exchange the occupied slots without changing event pointers or run
  // ordinals. Future messages always have a sequence above the last slot.
  const reorderWaiting = Effect.fn("QueuedRunOrder.reorder")(function* (
    command: Pick<OrchestrationV2QueuedRunReorder, "runId" | "threadId" | "beforeRunId">,
  ) {
    const rows = yield* sql<{ runId: RunId; position: number }>`
      SELECT effect_id AS "runId", COALESCE(json_extract(payload_json,'$.queuePosition'),event_sequence) AS position
      FROM orchestration_v2_effect_outbox
      WHERE thread_id=${command.threadId} AND status='pending' AND effect_type='provider-turn.wait'
      ORDER BY position`;
    const moved = moveWaitingRun(rows, command);
    if (!moved) return false;
    if (moved === rows) return true;
    const changes = moved.flatMap((row, i) =>
      row === rows[i] ? [] : [{ runId: row.runId, position: rows[i]!.position }],
    );
    // Only IDs selected from this thread in the same transaction reach
    // this update. Joining on the primary key lets SQLite walk json_each
    // once instead of rescanning the changes for every waiting row.
    yield* sql`UPDATE orchestration_v2_effect_outbox AS e
      SET payload_json=json_set(e.payload_json,'$.queuePosition',json_extract(change.value,'$.position'))
      FROM json_each(${encodeChanges(changes)}) AS change
      WHERE e.effect_id=json_extract(change.value,'$.runId')`;
    return true;
  });
  // Persist the hold with the original run, leaving pending outbox work
  // unclaimed. Recovery and normal delivery share the same eligibility query.
  const setQueueHeld = Effect.fn("QueuedRunOrder.setQueueHeld")(function* (
    threadId: ThreadId,
    held: boolean,
  ) {
    const changed = yield* sql`UPDATE orchestration_v2_projection_runs
      SET payload_json=json_set(payload_json,'$.queueHeld',json(${held ? "true" : "false"}))
      WHERE thread_id=${threadId} AND status='queued' AND run_id IN (
        SELECT effect_id FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
          AND effect_type='provider-turn.wait' AND status='pending') RETURNING 1`;
    return changed.length > 0;
  });
  return { nextWaiting, reorderWaiting, setQueueHeld };
});
