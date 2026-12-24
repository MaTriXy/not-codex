import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE peer_task_grants ADD COLUMN share_history INTEGER NOT NULL DEFAULT 0`;
  // A completed task can have many newer turns in the same thread.
  yield* sql`CREATE INDEX idx_assistant_reply_by_turn
    ON projection_thread_messages(thread_id,turn_id,created_at DESC,message_id DESC)
    WHERE role='assistant'`;
});
