import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Keep only the current intent. The switch event and the consuming run retain
// the durable history without copying prompts or native provider credentials.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_pending_context_handoffs (
    thread_id TEXT PRIMARY KEY,
    handoff_id TEXT NOT NULL UNIQUE,
    provider_instance_id TEXT NOT NULL
  )`;
});
