import { assert, it } from "@effect/vitest";
import { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeContextHandoffs } from "../../orchestration-v2/ContextHandoff.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

it.layer(NodeSqliteClient.layerMemory())("058_ClaudeForkPoints", (it) => {
  it.effect("preserves pending text forks and keeps messages sent before a delayed handoff", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("child");
      const parent = { prompt: "question", answer: "old reply" };
      yield* runMigrations({ toMigrationInclusive: 57 });
      yield* sql`INSERT INTO orchestration_v2_thread_forks VALUES
        ('child','{"threadId":"parent","turnId":"first","title":"Parent"}',json_array(json_object('prompt',${parent.prompt},'answer',${parent.answer})))`;
      yield* sql`INSERT INTO orchestration_v2_pending_context_handoffs VALUES ('child','workspace:fork','claudeAgent')`;
      yield* runMigrations();
      yield* runMigrations();
      const handoffs = yield* makeContextHandoffs;
      const legacy = yield* handoffs.prepare(threadId, "continue");
      assert.deepEqual(legacy?.history, [parent]);
      assert.equal(legacy?.nativeFork, undefined);

      const point = {
        sessionId: "56b47629-23f2-4b9b-8c4a-7d9b4886e934",
        messageId: "933cf065-8298-4de8-85ac-79b11416df20",
        identity: "account",
      };
      yield* sql`UPDATE orchestration_v2_thread_forks SET native_source_json=json_object(
        'sessionId',${point.sessionId},'messageId',${point.messageId},'identity',${point.identity},'handoffId','workspace:fork'
      ) WHERE thread_id='child'`;
      assert.deepEqual((yield* handoffs.prepare(threadId, "continue"))?.nativeFork, point);
      const slash = yield* handoffs.prepare(threadId, "/compact");
      assert.equal(slash?.consume, false);
      assert.equal(slash?.nativeFork, undefined);
      yield* sql`INSERT INTO projection_thread_messages
        (message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
        VALUES ('sent','child','turn','user','/compact',0,'2026-12-23','2026-12-23')`;
      yield* sql`INSERT INTO projection_turns
        (thread_id,turn_id,pending_message_id,state,requested_at,checkpoint_files_json)
        VALUES ('child','turn','sent','completed','2026-12-23','[]')`;
      const delayed = yield* handoffs.prepare(threadId, "continue");
      assert.equal(delayed?.nativeFork, undefined);
      assert.equal(delayed?.history?.length, 2);
      assert.deepEqual(delayed?.history?.[0], parent);
      assert.include(delayed?.history?.[1]?.prompt ?? "", "compact");
    }),
  );
});
