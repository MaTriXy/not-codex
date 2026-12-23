import {
  type ContextHandoffId,
  type ProviderInstanceId,
  type ThreadId,
  type ProviderHistoryExchange,
  PROVIDER_HISTORY_TEXT_LIMIT,
  PROVIDER_HISTORY_EXCHANGE_LIMIT,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { selectHistory } from "../provider/HandoffHistory.ts";

type Pending = { readonly id: ContextHandoffId; readonly target: ProviderInstanceId };

export const makeContextHandoffs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pending = Effect.fn("ContextHandoff.pending")(function* (threadId: ThreadId) {
    const [row] = yield* sql<Pending>`SELECT handoff_id AS id, provider_instance_id AS target
      FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${threadId}`;
    return row;
  });
  const schedule = Effect.fn("ContextHandoff.schedule")(function* (
    threadId: ThreadId,
    id: string,
    target: ProviderInstanceId,
    source: ProviderInstanceId,
  ) {
    const busy = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id=${threadId} AND status IN ('queued','starting','running')
      UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
        AND status IN ('pending','running') LIMIT 1`;
    if (busy.length) return false;
    if (source === target) {
      yield* sql`DELETE FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${threadId}`;
    } else {
      yield* sql`INSERT INTO orchestration_v2_pending_context_handoffs (thread_id,handoff_id,provider_instance_id)
        VALUES (${threadId},${id},${target}) ON CONFLICT(thread_id) DO UPDATE SET
        handoff_id=excluded.handoff_id,provider_instance_id=excluded.provider_instance_id`;
    }
    return true;
  });
  const prepare = Effect.fn("ContextHandoff.prepare")(function* (
    threadId: ThreadId,
    input: string,
  ) {
    const intent = yield* pending(threadId);
    if (!intent) return undefined;
    // Read from the visible projection after any rollback, and bound each
    // column in SQLite. Never include tool payloads, attachments or queued text.
    // A code point beyond the limit distinguishes an exact fit from a cut.
    const readLimit = PROVIDER_HISTORY_TEXT_LIMIT + 1;
    const exchanges =
      yield* sql<ProviderHistoryExchange>`SELECT substr(u.text,1,${readLimit}) AS prompt, substr(a.text,1,${readLimit}) AS answer
      FROM projection_turns t
      LEFT JOIN projection_thread_messages u ON u.thread_id=t.thread_id AND u.message_id=t.pending_message_id AND u.role='user'
      LEFT JOIN projection_thread_messages a ON a.thread_id=t.thread_id AND a.message_id=t.assistant_message_id AND a.role='assistant' AND a.is_streaming=0
      WHERE t.thread_id=${threadId} AND t.state='completed' AND (u.text <> '' OR a.text <> '')
      ORDER BY t.requested_at DESC,t.rowid DESC LIMIT ${PROVIDER_HISTORY_EXCHANGE_LIMIT}`;
    const history = selectHistory(input, exchanges);
    return {
      ...intent,
      history,
      consume: history !== undefined || exchanges.length === 0,
    };
  });
  const consume = Effect.fn("ContextHandoff.consume")(function* (
    threadId: ThreadId,
    id: ContextHandoffId,
    target: ProviderInstanceId,
  ) {
    const rows = yield* sql`DELETE FROM orchestration_v2_pending_context_handoffs
      WHERE thread_id=${threadId} AND handoff_id=${id} AND provider_instance_id=${target} RETURNING handoff_id`;
    return rows.length === 1;
  });
  return { pending, schedule, prepare, consume };
});
