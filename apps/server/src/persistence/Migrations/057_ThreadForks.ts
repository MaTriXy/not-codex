import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// The fork owns this snapshot. The original can move, roll back or disappear.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_thread_forks (
    thread_id TEXT PRIMARY KEY NOT NULL,
    source_json TEXT NOT NULL,
    history_json TEXT NOT NULL
  )`;
});
