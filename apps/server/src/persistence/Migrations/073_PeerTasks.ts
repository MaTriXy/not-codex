import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Existing discovery credentials never acquire execution rights through a migration.
  yield* sql`CREATE TABLE peer_task_grants(
 client_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,workspace_root TEXT NOT NULL,
 project_created_at TEXT NOT NULL, runtime_mode TEXT NOT NULL)`;
  yield* sql`CREATE TABLE peer_task_stops(client_id TEXT NOT NULL,task_id TEXT NOT NULL,PRIMARY KEY(client_id,task_id))`;
  yield* sql`CREATE TABLE peer_received_tasks(
 client_id TEXT NOT NULL,task_id TEXT NOT NULL,fingerprint TEXT NOT NULL,
 thread_id TEXT NOT NULL UNIQUE,run_id TEXT NOT NULL UNIQUE,
 PRIMARY KEY(client_id,task_id))`;
  yield* sql`CREATE TABLE peer_outgoing_tasks(
 task_id TEXT PRIMARY KEY,environment_id TEXT NOT NULL,secret_name TEXT NOT NULL,
 parent_thread_id TEXT NOT NULL,parent_run_id TEXT NOT NULL,provider_instance_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,request_json TEXT,result_json TEXT,
 detached INTEGER NOT NULL DEFAULT 0,cancel_requested INTEGER NOT NULL DEFAULT 0,finished INTEGER NOT NULL DEFAULT 0,
 next_check INTEGER NOT NULL, lease_until INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,deliver_after INTEGER NOT NULL)`;
  yield* sql`CREATE INDEX peer_open_tasks ON peer_outgoing_tasks(next_check) WHERE finished=0`;
  yield* sql`CREATE INDEX peer_notices ON peer_outgoing_tasks(deliver_after) WHERE finished=1 AND deliver_after>=0`;
  yield* sql`CREATE INDEX peer_parent_tasks ON peer_outgoing_tasks(parent_thread_id,parent_run_id)`;
});
