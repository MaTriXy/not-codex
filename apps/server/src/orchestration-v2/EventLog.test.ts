import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { canReplay, startEventLog } from "./EventLog.ts";

it.layer(NodeSqliteClient.layerMemory())("V2 event log identity", (it) => {
  it.effect("rejects a later branch of the same log after the restored database catches up", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const append = (id: string) => sql`INSERT INTO orchestration_events
        (event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
        VALUES (${id},'thread',${id},1,'thread.deleted','now','server','{}','{}')`;
      const original = yield* startEventLog;
      const [migration] = yield* sql<{
        head: number;
      }>`SELECT max(migration_id) AS head FROM effect_sql_migrations`;
      assert.isNumber(original.databaseMigration);
      assert.equal(original.databaseMigration, migration?.head);
      yield* append("survives");
      const lost = yield* Effect.gen(function* () {
        yield* sql`SAVEPOINT backup`;
        yield* append("lost");
        const branch = yield* startEventLog;
        assert.isTrue(branch.holds(original.id, 2));
        yield* sql`ROLLBACK TO backup`;
        yield* sql`RELEASE backup`;
        return branch;
      }).pipe(sql.withTransaction);
      const restored = yield* startEventLog;
      yield* append("replacement");
      yield* append("more");
      const restarted = yield* startEventLog;
      assert.isTrue(restarted.holds(original.id, 1));
      assert.isFalse(restarted.holds(original.id, 2));
      assert.isFalse(restarted.holds(lost.id, 1));
      assert.isTrue(restarted.holds(restored.id, 3));
      assert.isFalse(restarted.holds(restored.id, 4));
      assert.isFalse(canReplay(restarted, { afterSequence: 1, requestCompletionMarker: true }));
      assert.isTrue(canReplay(restarted, { afterSequence: 1 }));
    }),
  );

  it.effect("expires old identities without invalidating recent cursors", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
        INSERT INTO orchestration_v2_event_log_runs SELECT 'old-'||i,0 FROM n`;
      const active = yield* startEventLog;
      assert.isFalse(active.holds("old-1", 0));
      assert.isTrue(active.holds("old-2", 0));
      assert.isTrue(active.holds(active.id, 0));
    }),
  );
});
