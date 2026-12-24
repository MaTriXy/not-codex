import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One pending action per thread, independent of user auto-settlement settings.
  yield* sql`CREATE TABLE orchestration_v2_pending_thread_closes (
    thread_id TEXT PRIMARY KEY,
    command_id TEXT NOT NULL UNIQUE,
    action TEXT NOT NULL CHECK (action IN ('settle','archive')),
    run_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    requested_sequence INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`;
});
