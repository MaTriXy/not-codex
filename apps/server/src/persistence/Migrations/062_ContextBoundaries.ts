import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Queue order can change. The last visible turn at delivery identifies the
// boundary even if the projection is rebuilt with different SQLite row IDs.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_context_boundaries (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    previous_turn_id TEXT,
    first_turn_id TEXT,
    PRIMARY KEY(thread_id,run_id)
  )`;
});
