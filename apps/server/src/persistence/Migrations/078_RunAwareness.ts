import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Keep publication independent of the number of prior turns and text deltas.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_awareness_current ON orchestration_v2_projection_runs(
    thread_id, status IN ('starting','running','waiting'),coalesce(completed_at,requested_at),ordinal
  ) WHERE status NOT IN ('queued','preparing','rolled_back')`;
  yield* sql`CREATE INDEX idx_awareness_stops ON orchestration_events(stream_id,sequence)
    WHERE aggregate_kind='thread' AND event_type IN ('thread.session-stop-requested','thread.turn-interrupt-requested')`;
  yield* sql`CREATE INDEX idx_awareness_job_turn ON orchestration_v2_projection_run_attempts(
    thread_id,provider_instance_id,provider_turn_id)`;
});
