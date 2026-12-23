import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Only new sends have a known continuation identity. Keep a pointer into the
// existing attempt projection, never a second copy of a provider's cursor.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_provider_returns (
    thread_id TEXT NOT NULL,
    provider_instance_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    identity_hash TEXT NOT NULL,
    PRIMARY KEY (thread_id, provider_instance_id)
  )`;
});
