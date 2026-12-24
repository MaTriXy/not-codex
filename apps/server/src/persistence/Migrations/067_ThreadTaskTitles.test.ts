import { assert, it } from "@effect/vitest";
import { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeTaskTitleLookup } from "../../orchestration-v2/TaskTitleLookup.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("067_ThreadTaskTitles", (it) => {
  it.effect(
    "recovers a launch outside recent history without reading other threads or malformed tasks",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 66 });
        yield* sql`INSERT INTO projection_thread_activities
      (activity_id, thread_id, sequence, tone, kind, summary, payload_json, created_at) VALUES
      ('launch', 'one',1,'info','task.started','start','{"taskId":"work","detail":"Build"}','2026-01-01T00:00:00Z'),
      ('broken', 'one',2,'info','task.progress','invalid','{','2026-01-01T00:00:01Z'),
      ('later', 'two',3,'info','task.started','start','{"taskId":"work","title":"Deploy"}','2026-01-01T00:00:02Z')`;
        yield* runMigrations({ toMigrationInclusive: 67 });
        yield* sql`WITH RECURSIVE history(n) AS (VALUES(4) UNION ALL SELECT n+1 FROM history WHERE n<5000)
      INSERT INTO projection_thread_activities (activity_id,thread_id,sequence,tone,kind,summary,payload_json,created_at)
      SELECT 'event-'||n,'one',n,'info','task.progress','other',json_object('taskId','other-'||n,'title','Unrelated'),'2026-01-02T00:00:00Z'
      FROM history`;
        const title = yield* makeTaskTitleLookup;
        assert.equal(yield* title(ThreadId.make("one"), "work"), "Build");
        assert.equal(yield* title(ThreadId.make("two"), "work"), "Deploy");
        assert.equal(yield* title(ThreadId.make("one"), "missing"), undefined);
        const indexes = yield* sql<{
          name: string;
          partial: number;
        }>`PRAGMA index_list(projection_thread_activities)`;
        assert.ok(
          indexes.some((row) => row.name === "idx_thread_task_titles" && row.partial === 1),
        );
      }),
  );
});
