import { assert, it } from "@effect/vitest";
import { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeContextHandoffs } from "../../orchestration-v2/ContextHandoff.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("059_NativeForkPoints", (it) => {
  it.effect("keeps completed Claude points and pending native copies across migration 059", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 58 });
      yield* sql`INSERT INTO orchestration_v2_claude_fork_points VALUES ('parent','selected','run','account','session','message')`;
      yield* sql`INSERT INTO orchestration_v2_thread_forks VALUES ('child','{}','[]','{"sessionId":"session","messageId":"message","identity":"account","handoffId":"workspace:fork"}')`;
      yield* sql`INSERT INTO orchestration_v2_pending_context_handoffs VALUES ('child','workspace:fork','claudeAgent')`;
      yield* runMigrations();
      const [row] =
        yield* sql`SELECT session_id,message_id,session_file FROM orchestration_v2_native_fork_points`;
      assert.deepEqual(
        { ...row },
        { session_id: "session", message_id: "message", session_file: null },
      );
      const handoffs = yield* makeContextHandoffs;
      assert.deepEqual((yield* handoffs.prepare(ThreadId.make("child"), "continue"))?.nativeFork, {
        sessionId: "session",
        messageId: "message",
        identity: "account",
      });
    }),
  );
});
