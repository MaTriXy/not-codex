import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("071_DelegatedQueue", (it) => {
  it.effect("keeps pending reports and question reservations for each run of one child", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 70 });
      yield* sql`INSERT INTO orchestration_v2_pending_task_notices VALUES('one','parent','turn','codex','child','r1',123)`;
      yield* sql`INSERT INTO orchestration_v2_task_questions VALUES('q1','one','ask','activity','sent','claim')`;
      yield* runMigrations({ toMigrationInclusive: 71 });
      yield* sql`INSERT INTO orchestration_v2_pending_task_notices VALUES('two','parent','turn','codex','child','r2',0)`;
      yield* sql`INSERT INTO orchestration_v2_task_questions VALUES('q2','two','ask','second','pending',NULL)`;
      yield* sql`DELETE FROM orchestration_v2_pending_task_notices WHERE task_id='two'`;
      assert.deepStrictEqual(
        yield* sql`SELECT q.question_id,q.answer_event_id,n.run_id,n.deliver_after FROM orchestration_v2_task_questions q LEFT JOIN orchestration_v2_pending_task_notices n ON n.task_id=q.task_id`,
        [{ question_id: "q1", answer_event_id: "claim", run_id: "r1", deliver_after: 123 }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_live_task_questions`, []);
    }),
  );
});
