import { assert, it } from "@effect/vitest";
import { EventId, ProviderInstanceId, ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { delegatedWakeLaunches } from "./WakeOrigins.ts";
import { awarenessRunQuery, readAwarenessRun } from "./RunAwareness.ts";

it.layer(NodeSqliteClient.layerMemory())("RunAwareness", (it) => {
  it.effect("looks up the executing run and each background task by index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const thread = ThreadId.make("child");
      const plan = yield* sql<{
        detail: string;
      }>`EXPLAIN QUERY PLAN ${awarenessRunQuery(sql, thread)}`;
      const launches = delegatedWakeLaunches(
        sql,
        thread,
        EventId.make("wake"),
        ProviderInstanceId.make("team"),
        "2026-01-02",
      );
      const lookup = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN ${launches}`;
      const indexes = lookup.map((row) => row.detail).join("\n");
      assert.include(indexes, "idx_awareness_job_turn");
      assert.include(indexes, "idx_thread_task_titles (thread_id=? AND <expr>=?)");
      assert.match(indexes, /SEARCH r .*\(run_id=\?\)/, indexes);
      assert.match(indexes, /SEARCH e .*\(event_id=\?\)/);
      assert.match(indexes, /SEARCH owner .*\(run_id=\?\)/);
      assert.notMatch(indexes, /TEMP B-TREE|SCAN (?:orchestration_events|owner|e|a|t|r)\b/);
      const steps = plan.map((row) => row.detail).join("\n");
      assert.include(steps, "idx_awareness_current");
      assert.include(steps, "idx_awareness_job_turn");
      assert.include(steps, "idx_thread_task_titles (thread_id=? AND <expr>=?)");
      assert.notInclude(steps, "TEMP B-TREE");

      // A reused job ID after this wake, or a progress update on another turn,
      // must not take ownership from the launch that preceded it.
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        VALUES ('wake','child',4097,'claudeAgent','team','running','2026-01-02','{"backgroundWake":{"taskIds":["build"]}}')`;
      yield* sql`WITH RECURSIVE history(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM history WHERE n<4096)
        INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
        SELECT 'run-'||n,'child',n,'claudeAgent','team','completed','2026-01-01','{}' FROM history`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_instance_id,provider_thread_id,provider_turn_id,status,payload_json)
        VALUES ('attempt','child','run-1',1,'root','claudeAgent','team','native','original','completed','{}')`;
      yield* sql`INSERT INTO peer_received_tasks(client_id,task_id,thread_id,run_id,fingerprint)
        VALUES ('client','source','child','run-1','fingerprint')`;
      yield* sql`INSERT INTO projection_thread_activities
        (activity_id,thread_id,turn_id,sequence,tone,kind,summary,payload_json,created_at)
        SELECT run_id,thread_id,'other',ordinal,'info','task.started','other',json_object('taskId',run_id),requested_at
        FROM orchestration_v2_projection_runs WHERE status='completed'`;
      yield* sql`INSERT INTO projection_thread_activities
        (activity_id,thread_id,turn_id,sequence,tone,kind,summary,payload_json,created_at) VALUES
        ('start','child','original',0,'info','task.started','build','{"taskId":"build"}','2026-01-01'),
        ('progress','child','other',4097,'info','task.progress','build','{"taskId":"build"}','2026-01-01'),
        ('later','child','other',4098,'info','task.started','build','{"taskId":"build"}','2026-01-03')`;
      const wake = yield* readAwarenessRun(sql, thread, true);
      assert.equal(wake?.runId, "wake");
      assert.isTrue(wake?.delegated);
      yield* sql`UPDATE peer_received_tasks SET detached=1 WHERE run_id='run-1'`;
      assert.isFalse((yield* readAwarenessRun(sql, thread, true))?.delegated);
    }),
  );
});
