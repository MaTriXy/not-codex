import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Old checkpoints have no recorded child repositories. Never infer historical
// scopes from the current checkout, which may have moved or changed modules.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_turns ADD COLUMN checkpoint_workspace_json TEXT`;
});
