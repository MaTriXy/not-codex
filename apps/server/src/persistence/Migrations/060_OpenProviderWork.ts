import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Bootstrap checks open work against its owner. Keep closed history out of the scan.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_projection_turns_open ON projection_turns(state,thread_id)
    WHERE state='pending' OR state='running'`;
  yield* sql`CREATE INDEX idx_projection_sessions_open ON projection_thread_sessions(thread_id)
    WHERE status IN ('starting','running','ready') OR active_turn_id IS NOT NULL`;
});
