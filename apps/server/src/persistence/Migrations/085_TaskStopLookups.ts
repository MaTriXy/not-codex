import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Only open receipts compete for Stop. Only creation and deletion change thread identity.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX peer_open_panel_tasks ON peer_outgoing_tasks(
    parent_thread_id, environment_id, coalesce(child_thread_id,task_id)
  ) WHERE detached=0 AND finished=0 AND json_extract(result_json,'$.liveOwnerTaskId') IS NULL`;
  yield* sql`CREATE INDEX idx_task_thread_lifetime ON orchestration_events(stream_id,sequence)
    WHERE aggregate_kind='thread' AND event_type IN ('thread.deleted','thread.created')`;
});
