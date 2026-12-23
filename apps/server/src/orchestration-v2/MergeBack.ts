import {
  type OrchestrationCommand,
  type ThreadId,
  ProviderHistoryExchange,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import {
  boundHistoryText,
  renderInlineHistory,
  selectHistory,
} from "../provider/HandoffHistory.ts";
import type { makeContextHandoffs } from "./ContextHandoff.ts";

type MergeBack = Extract<OrchestrationCommand, { type: "thread.merge_back" }>;
const historySchema = Schema.fromJsonString(Schema.Array(ProviderHistoryExchange));
const encodeHistory = Schema.encodeSync(historySchema);
const decodeHistory = Schema.decodeUnknownEffect(historySchema);
const label = "Context from the forked conversation. No files were merged.\n";

export const makeMergeBacks = Effect.fn("makeMergeBacks")(function* (
  handoffs: Effect.Success<typeof makeContextHandoffs>,
) {
  const sql = yield* SqlClient.SqlClient;
  // Called in the same write transaction as the receipt. Check the real fork
  // relationship and both thread incarnations. A recreated parent can have
  // the same ID but must never receive the original conversation's history.
  const stage = Effect.fn("MergeBack.stage")(function* (command: MergeBack) {
    const { sourceThreadId, threadId, sourceTurnId } = command;
    const reject = (detail: string) =>
      new OrchestrationCommandInvariantError({ commandType: command.type, detail });
    if (yield* handoffs.isBusy(threadId))
      return yield* reject(
        "Finish the parent thread's active work and clear its queue before merging back.",
      );
    const [point] = yield* sql<{ position: number }>`
      SELECT t.row_id AS position FROM orchestration_v2_thread_forks f
      JOIN projection_threads source ON source.thread_id=f.thread_id AND source.deleted_at IS NULL
      JOIN projection_threads target ON target.thread_id=${threadId} AND target.deleted_at IS NULL
        AND target.archived_at IS NULL AND target.project_id=source.project_id
      JOIN projection_turns t ON t.thread_id=f.thread_id AND t.turn_id=${sourceTurnId} AND t.state='completed'
      WHERE f.thread_id=${sourceThreadId} AND json_extract(f.source_json,'$.threadId')=target.thread_id
        AND (SELECT sequence FROM orchestration_events WHERE aggregate_kind='thread'
          AND stream_id=target.thread_id AND event_type='thread.created' ORDER BY sequence DESC LIMIT 1)
          < (SELECT sequence FROM orchestration_events WHERE aggregate_kind='thread'
          AND stream_id=source.thread_id AND event_type='thread.created' ORDER BY sequence DESC LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts a
          WHERE a.thread_id=t.thread_id AND a.provider_turn_id=t.turn_id
            AND a.status IN ('superseded','rolled_back')
            AND json_extract(a.payload_json,'$.userMessageId')=t.pending_message_id)`;
    if (!point) return yield* reject("Select a completed reply in a fork of this parent thread.");
    const exchanges = yield* handoffs.readExchanges(sourceThreadId, null, point.position, false);
    if (exchanges[0]?.position !== point.position)
      return yield* reject("The selected reply has no visible text to merge back.");
    const snapshot = exchanges.map(({ prompt, answer }) => ({
      prompt: boundHistoryText(prompt),
      answer: boundHistoryText(answer),
    }));
    const saved = yield* sql`INSERT INTO orchestration_v2_pending_merge_backs
      (thread_id,source_thread_id,command_id,history_json)
      VALUES (${threadId},${sourceThreadId},${command.commandId},${encodeHistory(snapshot)})
      ON CONFLICT(thread_id) DO UPDATE SET command_id=excluded.command_id, history_json=excluded.history_json
        WHERE source_thread_id=excluded.source_thread_id RETURNING command_id`;
    if (!saved.length)
      return yield* reject(
        "Another fork has pending context. Send a message in the parent thread first.",
      );
  });
  const prepare = Effect.fn("MergeBack.prepare")(function* (threadId: ThreadId, input: string) {
    const [row] = yield* sql<{
      id: string;
      history: string;
    }>`SELECT command_id AS id,history_json AS history
      FROM orchestration_v2_pending_merge_backs WHERE thread_id=${threadId}`;
    if (!row) return undefined;
    const history = selectHistory(input, yield* decodeHistory(row.history), label.length);
    return {
      id: row.id,
      message: history ? label + renderInlineHistory(input, history) : undefined,
    };
  });
  const consume = Effect.fn("MergeBack.consume")(function* (threadId: ThreadId, id: string) {
    const rows =
      yield* sql`DELETE FROM orchestration_v2_pending_merge_backs WHERE thread_id=${threadId}
      AND command_id=${id} RETURNING command_id`;
    return rows.length === 1;
  });
  const invalidate = (threadId: ThreadId) => sql`DELETE FROM orchestration_v2_pending_merge_backs
    WHERE thread_id=${threadId} OR source_thread_id=${threadId}`;
  return { stage, prepare, consume, invalidate };
});
