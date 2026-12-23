import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Detail reads keep one current plan even after the owning turn leaves the page.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_thread_latest_plan ON projection_thread_activities(thread_id,sequence,created_at,activity_id)
    WHERE kind='turn.plan.updated'`;
});
