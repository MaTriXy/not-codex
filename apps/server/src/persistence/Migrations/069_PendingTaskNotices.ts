import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// No backfill: previously accepted tasks promised polling only. Updating
// Not Codex must not wake old conversations or launch unrequested turns.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_pending_task_notices (
    task_id TEXT PRIMARY KEY NOT NULL,
    parent_thread_id TEXT NOT NULL,
    parent_run_id TEXT NOT NULL,
    provider_instance_id TEXT NOT NULL,
    child_thread_id TEXT NOT NULL UNIQUE,
    run_id TEXT NOT NULL UNIQUE,
    deliver_after INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX idx_task_notices_parent ON orchestration_v2_pending_task_notices(parent_thread_id, parent_run_id)`;
});
