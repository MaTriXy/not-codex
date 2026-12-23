import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Worktrees share Git refs. Each workspace move needs a private baseline
// even when its turn count matches a checkpoint in the previous worktree.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_workspace_checkpoint_bases (
    thread_id TEXT PRIMARY KEY NOT NULL,
    turn_count INTEGER NOT NULL CHECK (turn_count >= 0),
    checkpoint_ref TEXT NOT NULL
  )`;
});
