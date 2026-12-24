import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// The Stop worker checks a starting run again after its provider turn attaches.
// Keep this predicate in sync with delegatedStopCandidates.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_stoppable_runs ON orchestration_v2_projection_runs(thread_id,run_id,status)
    WHERE status IN ('preparing','queued','running')`;
});
