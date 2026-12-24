import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { cjkSearchPairs, storedSearchText } from "../../orchestration-v2/messageSearchIndex.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE projection_thread_messages ADD COLUMN search_text TEXT`;
  yield* sql`ALTER TABLE projection_thread_messages ADD COLUMN search_pairs TEXT`;
  yield* sql`CREATE INDEX idx_message_search_recent ON projection_thread_messages(created_at DESC,message_id DESC)
    WHERE is_streaming=0 AND role IN ('assistant','user')`;
  // Most rows already contain plain text. Bound the amount of history in memory during an upgrade.
  let after = "";
  while (true) {
    const rows = yield* sql<{
      id: string;
      text: string;
    }>`SELECT message_id AS id,text FROM projection_thread_messages
      WHERE message_id>${after} AND is_streaming=0 AND role IN ('user','assistant')
      AND (instr(text,char(92)) OR instr(text,'](') OR instr(text,'&#9') OR length(CAST(text AS BLOB))!=length(text))
      ORDER BY message_id LIMIT 128`;
    if (!rows.length) break;
    for (const row of rows) {
      const readable = storedSearchText(row.text);
      const pairs = cjkSearchPairs(readable ?? row.text);
      if (readable !== null || pairs !== null)
        yield* sql`UPDATE projection_thread_messages SET search_text=${readable},search_pairs=${pairs} WHERE message_id=${row.id}`;
      after = row.id;
    }
  }
  // Some system SQLite builds omit FTS5. The bounded recent-message path also works there.
  const created = yield* sql`CREATE VIRTUAL TABLE orchestration_v2_message_search USING fts5(
    body,content='',contentless_delete=1,tokenize='trigram remove_diacritics 1')`.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) =>
        Predicate.hasProperty(error.reason.cause, "errcode") && error.reason.cause.errcode === 1,
      () => Effect.succeed(false),
    ),
  );
  if (!created) return;
  // The projection has text primary keys. SQLite can change its implicit rowids during VACUUM.
  yield* sql`CREATE TABLE orchestration_v2_search_keys(id INTEGER PRIMARY KEY,message_id TEXT NOT NULL UNIQUE)`;
  const eligible = (row: string) =>
    sql.literal(
      `${row}.is_streaming=0 AND ${row}.role IN ('assistant','user') AND length(${row}.text)>0`,
    );
  // Prefix the space-separated pairs with a space. Each pair can then use the same trigram index.
  const body = (row: string) =>
    sql.literal(
      `replace(replace(coalesce(${row}.search_text,${row}.text),'’',char(39)),'‘',char(39))||coalesce(' '||${row}.search_pairs,'')`,
    );
  yield* sql`INSERT INTO orchestration_v2_search_keys(message_id)
    SELECT m.message_id FROM projection_thread_messages m WHERE ${eligible("m")} ORDER BY m.created_at,m.message_id`;
  yield* sql`INSERT INTO orchestration_v2_message_search(rowid,body)
    SELECT k.id,${body("m")} FROM orchestration_v2_search_keys k
    JOIN projection_thread_messages m ON m.message_id=k.message_id`;
  const add = sql`INSERT INTO orchestration_v2_search_keys(message_id) SELECT new.message_id WHERE ${eligible("new")};
    INSERT INTO orchestration_v2_message_search(rowid,body)
      SELECT id,${body("new")} FROM orchestration_v2_search_keys WHERE message_id=new.message_id;`;
  const remove = sql`DELETE FROM orchestration_v2_message_search WHERE rowid=(
      SELECT id FROM orchestration_v2_search_keys WHERE message_id=old.message_id);
    DELETE FROM orchestration_v2_search_keys WHERE message_id=old.message_id;`;
  yield* sql`CREATE TRIGGER thread_search_insert AFTER INSERT ON projection_thread_messages
    WHEN ${eligible("new")} BEGIN ${add} END`;
  yield* sql`CREATE TRIGGER thread_search_delete AFTER DELETE ON projection_thread_messages
    WHEN ${eligible("old")} BEGIN ${remove} END`;
  yield* sql`CREATE TRIGGER thread_search_update AFTER UPDATE OF message_id,role,is_streaming,text,search_text,search_pairs ON projection_thread_messages
    WHEN (${eligible("new")} OR ${eligible("old")}) AND (new.is_streaming!=old.is_streaming OR new.role!=old.role
      OR new.message_id!=old.message_id OR new.text!=old.text OR new.search_text IS NOT old.search_text OR new.search_pairs IS NOT old.search_pairs)
    BEGIN ${remove} ${add} END`;
});
