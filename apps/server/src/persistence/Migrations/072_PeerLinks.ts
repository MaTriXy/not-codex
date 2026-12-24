import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Outgoing bearer tokens belong in ServerSecretStore. Incoming credentials
// can authorize only the peer tool surface and have no browser session.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE peer_links (
    environment_id TEXT PRIMARY KEY, label TEXT NOT NULL, urls_json TEXT NOT NULL,
    access TEXT NOT NULL, secret_name TEXT NOT NULL UNIQUE,
    linked_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    last_reached_at INTEGER, last_error TEXT
  )`;
  yield* sql`CREATE TABLE peer_clients (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    access TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`;
});
