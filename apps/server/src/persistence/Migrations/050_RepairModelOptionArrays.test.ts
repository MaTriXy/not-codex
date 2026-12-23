import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("050_RepairModelOptionArrays", (it) => {
  it.effect("repairs legacy stringified selections without changing other provider data", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 49 });
      const encode = Schema.encodeEffect(Schema.UnknownFromJsonString);
      const decode = Schema.decodeUnknownEffect(Schema.UnknownFromJsonString);
      const options = [
        { id: "fastMode", value: false },
        { id: "effort", value: "max" },
      ];
      const selection = {
        instanceId: "codex_work",
        model: "custom",
        options: yield* encode(options),
      };
      const encoded = yield* encode(selection);
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,default_model_selection_json,scripts_json,created_at,updated_at)
        VALUES ('p','P','/p',${encoded},'[]','now','now')`;
      yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,created_at,updated_at)
        VALUES ('t','p','T',${encoded},'now','now')`;
      for (const [index, value] of [
        selection,
        { ...selection, options: "invalid" },
        { ...selection, options },
      ].entries()) {
        yield* sql`INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
          VALUES (${String(index)},'thread','t',${index},'thread.turn-start-requested','now','user',${yield* encode({ modelSelection: value })},'{}')`;
      }
      yield* runMigrations();
      const rows = yield* sql<{
        value: string;
      }>`SELECT default_model_selection_json AS value FROM projection_projects
        UNION ALL SELECT model_selection_json FROM projection_threads
        UNION ALL SELECT json_extract(payload_json,'$.modelSelection') FROM orchestration_events`;
      const repaired = { ...selection, options };
      assert.deepStrictEqual(yield* Effect.forEach(rows, (row) => decode(row.value)), [
        repaired,
        repaired,
        repaired,
        { ...selection, options: "invalid" },
        repaired,
      ]);
    }),
  );
});
