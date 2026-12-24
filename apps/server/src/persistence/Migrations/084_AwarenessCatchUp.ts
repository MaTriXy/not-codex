import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Catch-up uses time ranges across threads, not the history of each conversation.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_awareness_pending ON projection_threads(thread_id)
    WHERE pending_approval_count>0 OR pending_user_input_count>0`;
  yield* sql`CREATE INDEX idx_awareness_sessions ON projection_thread_sessions(thread_id)
    WHERE status IN ('starting','running')`;
  yield* sql`CREATE INDEX idx_awareness_results ON orchestration_v2_projection_runs(completed_at,thread_id)
    WHERE status IN ('completed','failed')`;
  yield* sql`CREATE INDEX idx_awareness_turn_results ON projection_turns(completed_at,thread_id,turn_id)
    WHERE completed_at IS NOT NULL`;
});
