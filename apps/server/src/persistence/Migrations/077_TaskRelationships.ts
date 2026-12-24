import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A live instruction shares its owner's row. Exclude it at write time
  // so navigation never parses archived reports to identify these aliases.
  yield* sql`CREATE INDEX peer_task_relationships ON peer_outgoing_tasks(
    parent_thread_id,environment_id,child_thread_id,parent_run_id,secret_name,finished
  ) WHERE detached=0 AND json_extract(result_json,'$.liveOwnerTaskId') IS NULL`;
  yield* sql`DROP INDEX IF EXISTS peer_panel_children`;
});
