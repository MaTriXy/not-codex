import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import addUnsettledAt from "./048_ProjectionThreadsUnsettledAt.ts";

it.layer(NodeSqliteClient.layerMemory())("048_ProjectionThreadsUnsettledAt", (it) => {
  it.effect("upgrades the local linked-PR schema and tolerates a pre-existing timestamp", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 47 });
      yield* runMigrations({ toMigrationInclusive: 48 });
      yield* addUnsettledAt;

      const columns = yield* sql<{ readonly name: string; readonly notnull: number }>`
        PRAGMA table_info(projection_threads)
      `;
      assert.ok(columns.some((column) => column.name === "linked_pull_request_json"));
      assert.equal(columns.find((column) => column.name === "unsettled_at")?.notnull, 0);
    }),
  );
});
