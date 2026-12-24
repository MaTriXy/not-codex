import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Keep single-link rows untouched. Index secondary owners so a branch refresh
// does not have to parse the links of every thread in the database.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_threads ADD COLUMN additional_pull_requests_json TEXT`;
  yield* sql`CREATE TABLE projection_additional_pr_owners (
    thread_id TEXT NOT NULL, number INTEGER NOT NULL, url TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX idx_additional_pr_number ON projection_additional_pr_owners(number)`;
  yield* sql`CREATE INDEX idx_additional_pr_thread ON projection_additional_pr_owners(thread_id)`;
  yield* sql`CREATE TRIGGER additional_pr_insert AFTER INSERT ON projection_threads
    WHEN NEW.additional_pull_requests_json IS NOT NULL BEGIN
      INSERT INTO projection_additional_pr_owners
      SELECT NEW.thread_id, json_extract(value,'$.number'), json_extract(value,'$.url')
      FROM json_each(NEW.additional_pull_requests_json);
    END`;
  yield* sql`CREATE TRIGGER additional_pr_update AFTER UPDATE OF additional_pull_requests_json ON projection_threads
    WHEN NEW.additional_pull_requests_json IS NOT OLD.additional_pull_requests_json BEGIN
      DELETE FROM projection_additional_pr_owners WHERE thread_id=OLD.thread_id;
      INSERT INTO projection_additional_pr_owners
      SELECT NEW.thread_id, json_extract(value,'$.number'), json_extract(value,'$.url')
      FROM json_each(NEW.additional_pull_requests_json);
    END`;
  yield* sql`CREATE TRIGGER additional_pr_delete AFTER DELETE ON projection_threads
    WHEN OLD.additional_pull_requests_json IS NOT NULL BEGIN
      DELETE FROM projection_additional_pr_owners WHERE thread_id=OLD.thread_id;
    END`;
});
