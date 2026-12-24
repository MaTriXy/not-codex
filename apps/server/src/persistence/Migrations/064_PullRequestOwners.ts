import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Archived links still reserve a PR. Deleted threads release it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_thread_pull_request_owners ON projection_threads(
      json_extract(linked_pull_request_json,'$.number'))
      WHERE linked_pull_request_json IS NOT NULL AND deleted_at IS NULL`;
});
