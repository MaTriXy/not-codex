import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Preserve completed Claude turns and existing forks awaiting their first send.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_claude_fork_points RENAME TO orchestration_v2_native_fork_points`;
  yield* sql`ALTER TABLE orchestration_v2_native_fork_points ADD COLUMN session_file TEXT`;
  yield* sql`ALTER TABLE orchestration_v2_thread_forks RENAME COLUMN claude_source_json TO native_source_json`;
});
