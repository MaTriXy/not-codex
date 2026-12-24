import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE provider_auto_update_releases (
    installation TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    install_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX orchestration_v2_provider_work_idx ON orchestration_v2_projection_runs(status)
    WHERE status IN ('queued','preparing','starting','running','waiting')`;
});
