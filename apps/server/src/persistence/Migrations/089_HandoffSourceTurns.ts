import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A history exchange has a turn ID but no provider instance. Look up only
  // the selected turns, including completed attempts from previous sessions.
  yield* sql`CREATE INDEX idx_handoff_source_turn
    ON orchestration_v2_projection_run_attempts(thread_id, provider_turn_id)
    WHERE provider_turn_id IS NOT NULL AND status!='pending'`;
});
