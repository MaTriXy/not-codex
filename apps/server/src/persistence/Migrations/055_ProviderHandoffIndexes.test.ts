import { assert, it } from "@effect/vitest";
import { PROVIDER_HISTORY_EXCHANGE_LIMIT, ProviderInstanceId, ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeContextHandoffs } from "../../orchestration-v2/ContextHandoff.ts";
import { describeHandoff } from "../../orchestration-v2/HandoffDisplay.ts";
import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import createContextBoundaries from "./062_ContextBoundaries.ts";

it.layer(NodeSqliteClient.layerMemory())("055_ProviderHandoffIndexes", (it) => {
  it.effect("reads the same recent history after upgrade without sorting the whole thread", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const threadId = ThreadId.make("thread");
      const count = PROVIDER_HISTORY_EXCHANGE_LIMIT + 2;
      yield* sql`INSERT INTO orchestration_v2_pending_context_handoffs VALUES (${threadId},'switch','claudeAgent')`;
      yield* sql`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<${count})
        INSERT INTO projection_turns(thread_id,turn_id,pending_message_id,state,requested_at,checkpoint_files_json)
        SELECT ${threadId},'turn-'||n,'user-'||n,'completed','now','[]' FROM seq ORDER BY n`;
      yield* sql`INSERT INTO projection_thread_messages(message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
        SELECT pending_message_id,thread_id,turn_id,'user',pending_message_id,0,'now','now' FROM projection_turns`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs
        SELECT turn_id,thread_id,row_id,'codex','codex','native','completed','now','now',json_object('userMessageId',pending_message_id) FROM projection_turns`;
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
        SELECT turn_id,thread_id,turn_id,1,'node','codex','codex','native',turn_id,
          CASE WHEN row_id=4 THEN 'superseded' ELSE 'completed' END,json_object('userMessageId',pending_message_id)
        FROM projection_turns`;
      yield* sql`INSERT INTO projection_thread_messages(message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
        VALUES ('follow',${threadId},'turn-5','user','follow-up',0,'now','now')`;
      yield* sql`INSERT INTO orchestration_v2_effect_outbox(effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
        VALUES ('steer',1,'cmd',${threadId},'provider-turn.steer','{"runId":"turn-5","turnId":"turn-5","messageId":"follow"}','succeeded','now','now','now')`;

      // The current reader requires this table even on the pre-index fixture.
      yield* createContextBoundaries;
      const handoffs = yield* makeContextHandoffs;
      const before = yield* handoffs.prepare(threadId, "continue");
      assert.lengthOf(before?.history ?? [], PROVIDER_HISTORY_EXCHANGE_LIMIT);
      assert.deepEqual(
        before?.history?.slice(0, 3).map((item) => item.prompt),
        ["user-2", "user-3", "user-5\nfollow-up"],
      );
      yield* sql`DROP TABLE orchestration_v2_context_boundaries`;
      yield* runMigrations();
      yield* runMigrations();

      const spans: Tracer.NativeSpan[] = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const after = yield* handoffs.prepare(threadId, "continue").pipe(Effect.withTracer(tracer));
      assert.deepEqual(after, before);
      const query = spans
        .map((span) => span.attributes.get("db.query.text"))
        .find(
          (text): text is string => typeof text === "string" && text.includes("WITH steers AS"),
        );
      assert.isDefined(query);
      const plan = (yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`))
        .map((row) => row.detail)
        .join("\n");
      assert.include(plan, "idx_projection_turns_thread_row");
      assert.include(plan, "orchestration_v2_superseded_turn_idx");
      assert.include(plan, "orchestration_v2_delivered_steer_idx");
      assert.notInclude(plan, "USE TEMP B-TREE FOR ORDER BY");

      // Source attribution must start from the selected positions, even when
      // the thread has many more attempts than fit in one handoff.
      assert.isDefined(after);
      const target = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "sonnet" };
      spans.length = 0;
      const handoff = yield* describeHandoff(sql, threadId, target, after.positions).pipe(
        Effect.withTracer(tracer),
      );
      assert.strictEqual(handoff.exchangeCount, PROVIDER_HISTORY_EXCHANGE_LIMIT);
      const lookup = spans
        .map((span) => span.attributes.get("db.query.text"))
        .find(
          (text): text is string =>
            typeof text === "string" && text.includes("orchestration_v2_projection_run_attempts"),
        );
      assert.isDefined(lookup);
      const sourcePlan = (yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${lookup}`))
        .map((row) => row.detail)
        .join("\n");
      assert.include(sourcePlan, "idx_handoff_source_turn (thread_id=? AND provider_turn_id=?)");
      assert.include(sourcePlan, "rowid=?");
    }),
  );
});
