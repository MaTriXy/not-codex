import { assert, it } from "@effect/vitest";
import { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { latestPendingStartQuery } from "./RunProjection.ts";
import { providerCallerQuery } from "./WorktreeHandoff.ts";
import { makeTaskNoticeStore } from "./TaskNoticeStore.ts";

it.layer(NodeSqliteClient.layerMemory())("V2 run selection", (it) => {
  it.effect("limits provider ownership checks to the latest or running run", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const thread = ThreadId.make("caller");
      for (const mode of [undefined, "organization"] as const) {
        const plan = yield* sql<{
          detail: string;
        }>`EXPLAIN QUERY PLAN ${providerCallerQuery(sql, thread, mode)}`;
        const steps = plan.map((row) => row.detail).join("\n");
        assert.notMatch(steps, /SCAN (?:r|a|e|start|sent)\b/, steps);
        assert.match(
          steps,
          mode ? /SEARCH r .*thread_id=\? AND status=\?/ : /SEARCH r .*thread_id=\? AND ordinal=\?/,
          steps,
        );
        assert.include(steps, "idx_awareness_stops");
      }
    }),
  );
  it.effect("restores a pending start without reading completed runs", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const thread = ThreadId.make("long-thread");
      const query = latestPendingStartQuery(sql, thread);
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN ${query}`;
      const steps = plan.map((row) => row.detail).join("\n");
      assert.match(steps, /SEARCH r .*thread_id=\? AND status=\?/, steps);
      yield* sql`WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<4096)
        INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        SELECT 'run-'||n,${thread},n,'codex','codex',
          CASE WHEN n=1 THEN 'preparing' WHEN n=4096 THEN 'cancelled' ELSE 'completed' END,'2026-12-01',json_object('ordinal',n)
        FROM history`;
      assert.deepEqual(yield* query, [{ payload_json: '{"ordinal":1}' }]);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='run-1'`;
      assert.deepEqual(yield* query, []);
    }),
  );
  it.effect("reads only pending deliveries and the matching attempts and replies", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const store = yield* makeTaskNoticeStore;
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN ${store.ready(0)}`;
      const steps = plan.map((row) => row.detail).join("\n");
      assert.notInclude(steps, "idx_projection_threads_shell_archived", steps);
      // The linked question view starts with live question handles. A lookup
      // by parent instead would include the parent's old task receipts.
      assert.notInclude(steps, "peer_parent_tasks");
      assert.notInclude(steps, "peer_follow_up_source");
      assert.match(steps, /SEARCH n .*task_id=\?/, steps);
      assert.include(steps, "idx_assistant_reply_by_turn");
      assert.match(steps, /SEARCH a .*run_id=\? AND attempt_ordinal=\?/);
      assert.include(steps, "peer_notices");
      assert.notMatch(steps, /SCAN (?:parent|r|a|m|p|c)\b/);
    }),
  );
  it.effect("delivers due linked results once the parent can receive them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const store = yield* makeTaskNoticeStore;
      yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,created_at,updated_at)
        VALUES('parent','project','Parent','{}','2026-12-01','2026-12-01')`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        VALUES ('owner','parent',1,'codex','codex','completed','2026-12-01','{}'),
               ('pending','parent',2,'codex','codex','queued','2026-12-02','{}')`;
      // The first 4096 results have already been delivered.
      yield* sql`WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<4098)
        INSERT INTO peer_outgoing_tasks(task_id,environment_id,secret_name,parent_thread_id,parent_run_id,
          provider_instance_id,fingerprint,result_json,next_check,finished,deliver_after)
        SELECT 'remote-'||n,'remote','pinned','parent','owner','codex','test',
          json_object('childThreadId','child','status','completed','summary','report-'||n),0,1,
          CASE WHEN n<=4096 THEN -1 ELSE n END FROM history`;
      assert.deepEqual(yield* store.ready(4097), []);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='cancelled' WHERE run_id='pending'`;
      const due = yield* store.ready(4097);
      assert.deepEqual(
        due.map((row) => [row.taskId, row.report]),
        [["remote-4097", "report-4097"]],
      );
      yield* sql`UPDATE peer_outgoing_tasks SET deliver_after=-1 WHERE task_id='remote-4097'`;
      assert.deepEqual(
        (yield* store.ready(4098)).map((row) => row.taskId),
        ["remote-4098"],
      );
      yield* sql`UPDATE projection_threads SET archived_at='2026-12-03' WHERE thread_id='parent'`;
      assert.deepEqual(yield* store.ready(4098), []);
    }),
  );
});
