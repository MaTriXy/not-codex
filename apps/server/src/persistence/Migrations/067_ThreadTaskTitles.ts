import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Keep the task lookup independent of the size of the conversation. Do not
// parse unrelated payloads or fail an upgrade on a malformed legacy row.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_thread_task_titles ON projection_thread_activities(
    thread_id, CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.taskId') END,
    sequence, created_at, activity_id
  ) WHERE kind IN ('task.started','task.progress')`;
});
