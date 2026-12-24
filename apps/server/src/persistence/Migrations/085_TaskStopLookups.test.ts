import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("085_TaskStopLookups", (it) => {
  it.effect("indexes only open owners and lifecycle events during an upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 84 });
      yield* sql`WITH RECURSIVE counts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM counts WHERE n<4096)
      INSERT INTO peer_outgoing_tasks(task_id,environment_id,secret_name,parent_thread_id,parent_run_id,
        provider_instance_id,fingerprint,result_json,finished,detached,next_check,deliver_after,child_thread_id)
      SELECT 'remote-'||n,'device','link','parent','run','codex','test',
      CASE WHEN n=4095 THEN '{"liveOwnerTaskId":"remote-4096"}' ELSE NULL END,n<4094,n=4094,0,-1,'child' FROM counts`;
      yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,
        occurred_at,actor_kind,payload_json,metadata_json)
      SELECT task_id,'thread','child',rowid,
        CASE rowid WHEN 1 THEN 'thread.created' WHEN 4096 THEN 'thread.deleted' ELSE 'thread.message-sent' END,
        '2026-01-01T00:00:00.000Z','system','{}','{}' FROM peer_outgoing_tasks`;
      yield* runMigrations();
      const owners = yield* sql<{
        id: string;
      }>`SELECT task_id AS id FROM peer_outgoing_tasks INDEXED BY peer_open_panel_tasks
      WHERE detached=0 AND finished=0 AND json_extract(result_json,'$.liveOwnerTaskId') IS NULL`;
      assert.deepStrictEqual(
        owners.map((row) => row.id),
        ["remote-4096"],
      );
      const events = yield* sql<{
        version: number;
      }>`SELECT stream_version AS version FROM orchestration_events INDEXED BY idx_task_thread_lifetime
      WHERE aggregate_kind='thread' AND event_type IN ('thread.deleted','thread.created') ORDER BY sequence`;
      assert.deepStrictEqual(
        events.map((event) => event.version),
        [1, 4096],
      );
      for (const table of ["peer_outgoing_tasks", "orchestration_events"]) {
        const [row] = yield* sql<{ total: number }>`SELECT count(*) AS total FROM ${sql(table)}`;
        assert.strictEqual(row?.total, 4096);
      }
    }),
  );
});
