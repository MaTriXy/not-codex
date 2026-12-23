import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("049_OrchestrationV2", (it) => {
  it.effect("upgrades populated Not Codex databases without replaying historical work", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 48 });
      yield* sql`INSERT INTO integration_connector_state VALUES ('loopany','{"cursor":"saved"}','2026-01-01')`;
      yield* sql`INSERT INTO orchestration_command_receipts VALUES ('accepted','thread','t','2026-01-01',1,'accepted',NULL)`;
      yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json) VALUES ('existing','thread','t',1,'thread.turn-start-requested','2026-01-01','user','{}','{}')`;
      yield* runMigrations();
      yield* runMigrations();
      assert.equal(
        (yield* sql`SELECT command_type FROM orchestration_command_receipts`)[0]?.command_type,
        "legacy",
      );
      assert.equal(
        (yield* sql`SELECT application_event_version FROM orchestration_events`)[0]
          ?.application_event_version,
        1,
      );
      assert.equal((yield* sql`SELECT * FROM orchestration_v2_effect_outbox`).length, 0);
      assert.equal(
        (yield* sql`SELECT state_json FROM integration_connector_state`)[0]?.state_json,
        '{"cursor":"saved"}',
      );
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }),
  );
});
