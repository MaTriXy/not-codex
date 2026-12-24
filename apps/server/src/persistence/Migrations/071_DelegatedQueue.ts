import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import createQuestions from "./070_DelegatedQuestions.ts";

// Each queued task keeps a separate result. SQLite cannot drop an inline
// UNIQUE constraint. Rebuild both sides of the question FK in one migration.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP VIEW orchestration_v2_live_task_questions`;
  yield* sql`ALTER TABLE orchestration_v2_task_questions RENAME TO previous_task_questions`;
  yield* sql`ALTER TABLE orchestration_v2_pending_task_notices RENAME TO previous_task_notices`;
  yield* sql`CREATE TABLE orchestration_v2_pending_task_notices (
    task_id TEXT PRIMARY KEY NOT NULL,
    parent_thread_id TEXT NOT NULL,
    parent_run_id TEXT NOT NULL,
    provider_instance_id TEXT NOT NULL,
    child_thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL UNIQUE,
    deliver_after INTEGER NOT NULL
  )`;
  yield* sql`INSERT INTO orchestration_v2_pending_task_notices SELECT * FROM previous_task_notices`;
  yield* createQuestions;
  yield* sql`INSERT INTO orchestration_v2_task_questions SELECT * FROM previous_task_questions`;
  yield* sql`DROP TABLE previous_task_questions`;
  yield* sql`DROP TABLE previous_task_notices`;
  yield* sql`CREATE INDEX idx_task_notices_parent ON orchestration_v2_pending_task_notices(parent_thread_id,parent_run_id)`;
  yield* sql`CREATE INDEX idx_task_notices_child ON orchestration_v2_pending_task_notices(child_thread_id)`;
  // Edits by a user transfer ownership permanently, even after the
  // original notice has been acknowledged or discarded by Stop.
  yield* sql`CREATE TABLE orchestration_v2_detached_task_runs (run_id TEXT PRIMARY KEY NOT NULL)`;
});
