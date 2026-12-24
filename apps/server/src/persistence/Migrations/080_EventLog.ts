import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_event_log_runs (
    id TEXT PRIMARY KEY NOT NULL,
    started_after INTEGER NOT NULL
  )`;
});
