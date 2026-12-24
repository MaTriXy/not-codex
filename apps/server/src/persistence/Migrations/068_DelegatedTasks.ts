import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// A parent can outlive many provider sessions. Keep task discovery independent
// of the rest of the event log. Skip malformed metadata from older versions.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_delegated_tasks_parent ON orchestration_events(
    json_extract(metadata_json,'$.delegatedTask.parentThreadId'), event_id
  ) WHERE event_type='thread.turn-start-requested' AND json_valid(metadata_json)
      AND command_id GLOB 'delegate-*'`;
});
