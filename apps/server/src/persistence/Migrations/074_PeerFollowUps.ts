import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A thread has several tasks. A steer has its own receipt until the
  // provider reads it or hands it back to the queue.
  yield* sql`ALTER TABLE peer_received_tasks RENAME TO peer_initial_tasks`;
  yield* sql`CREATE TABLE peer_received_tasks(
 client_id TEXT NOT NULL,task_id TEXT NOT NULL,fingerprint TEXT NOT NULL,
 thread_id TEXT NOT NULL,run_id TEXT NOT NULL,message_id TEXT,delivery TEXT,
 receipt_event_id TEXT,live_owner_task TEXT,detached INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(client_id,task_id))`;
  yield* sql`INSERT INTO peer_received_tasks(client_id,task_id,fingerprint,thread_id,run_id)
 SELECT client_id,task_id,fingerprint,thread_id,run_id FROM peer_initial_tasks`;
  yield* sql`DROP TABLE peer_initial_tasks`;
  yield* sql`CREATE UNIQUE INDEX peer_run_owner ON peer_received_tasks(run_id) WHERE live_owner_task IS NULL`;
  yield* sql`CREATE UNIQUE INDEX peer_sent_message ON peer_received_tasks(thread_id,message_id)`;
  yield* sql`CREATE INDEX peer_follow_up_source ON peer_outgoing_tasks(parent_thread_id,provider_instance_id,environment_id,json_extract(result_json,'$.childThreadId')) WHERE detached=0`;
});
