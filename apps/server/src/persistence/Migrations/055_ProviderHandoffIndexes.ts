import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// ContextHandoff.prepare reads the newest visible exchanges in projection order.
// Let SQLite stop at the history limit before visiting older message bodies.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_projection_turns_thread_row
    ON projection_turns(thread_id, row_id)`;
  // A completed turn usually has no superseded attempt. Check that in one
  // lookup instead of visiting every attempt in the thread for each turn.
  yield* sql`CREATE INDEX orchestration_v2_superseded_turn_idx
    ON orchestration_v2_projection_run_attempts(thread_id, provider_turn_id)
    WHERE status='superseded'`;
  yield* sql`CREATE INDEX orchestration_v2_delivered_steer_idx
    ON orchestration_v2_effect_outbox(thread_id, event_sequence)
    WHERE effect_type='provider-turn.steer' AND status='succeeded'`;
});
