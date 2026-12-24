import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep display metadata after dispatch discards the original instruction.
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN panel_title TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN panel_role TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN panel_model TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN requested_at TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN started_at TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN completed_at TEXT`;
  yield* sql`ALTER TABLE peer_outgoing_tasks ADD COLUMN child_thread_id TEXT`;
  yield* sql`UPDATE peer_outgoing_tasks SET child_thread_id=coalesce(json_extract(result_json,'$.childThreadId'),json_extract(request_json,'$.threadId')),
  panel_title=json_extract(request_json,'$.title'),panel_model=json_extract(request_json,'$.target.model')`;
  yield* sql`CREATE INDEX peer_panel_children ON peer_outgoing_tasks(parent_thread_id,environment_id,child_thread_id) WHERE detached=0`;
});
