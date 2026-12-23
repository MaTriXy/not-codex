import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_pending_merge_backs (
    thread_id TEXT PRIMARY KEY NOT NULL,
    source_thread_id TEXT NOT NULL,
    command_id TEXT NOT NULL,
    history_json TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX orchestration_v2_merge_back_source_idx
    ON orchestration_v2_pending_merge_backs(source_thread_id)`;
});
