import type * as Statement from "effect/unstable/sql/Statement";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Effect from "effect/Effect";

// SQLite can erase a subquery's JSON subtype. Migration 026 then stored an
// escaped string instead of an array on databases upgraded before its fix.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const repair = (table: string, column: string, path: string, filter: Statement.Fragment) => {
    const value = sql(column);
    const options = sql`json_extract(${value}, ${path})`;
    return sql`
      UPDATE ${sql(table)}
      SET ${value} = json_set(${value}, ${path}, json(${options}))
      WHERE ${filter} AND CASE
        WHEN json_valid(${value}) THEN CASE
          WHEN json_type(${value},${path}) = 'text' AND json_valid(${options})
          THEN json_type(${options}) = 'array'
        END
      END
    `;
  };
  yield* repair("projection_projects", "default_model_selection_json", "$.options", sql`1`);
  yield* repair("projection_threads", "model_selection_json", "$.options", sql`1`);
  yield* repair(
    "orchestration_events",
    "payload_json",
    "$.defaultModelSelection.options",
    sql`event_type IN ('project.created','project.meta-updated')`,
  );
  yield* repair(
    "orchestration_events",
    "payload_json",
    "$.modelSelection.options",
    sql`event_type IN ('thread.created','thread.meta-updated','thread.turn-start-requested')`,
  );
});
