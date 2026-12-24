import {
  type NativeForkPoint,
  type ContextHandoffId,
  type ProviderInstanceId,
  type ThreadId,
  TurnId,
  ThreadSideChatSource,
  ThreadForkSource,
  ProviderHistoryExchange,
  PROVIDER_HISTORY_TEXT_LIMIT,
  PROVIDER_HISTORY_EXCHANGE_LIMIT,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { boundHistoryText, selectHistory } from "../provider/HandoffHistory.ts";

export interface NativeForkSource extends NativeForkPoint {
  readonly identity: string;
}

export interface ProviderReturn {
  readonly identity: string;
  readonly nativeThreadId: string;
  readonly runId: string;
  readonly history: ReadonlyArray<ProviderHistoryExchange> | undefined;
}

type Pending = { readonly id: ContextHandoffId; readonly target: ProviderInstanceId };

export const StoredForkSource = Schema.Union([
  ThreadForkSource,
  Schema.Struct({ sideChatOf: ThreadSideChatSource }),
]);
const encodeSource = Schema.encodeSync(Schema.fromJsonString(StoredForkSource));
const encodeHistory = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(ProviderHistoryExchange)),
);
const workspacePrefix = "workspace:";
const isWorkspaceHandoff = (intent: Pending | undefined) =>
  intent?.id.startsWith(workspacePrefix) === true;

export const makeContextHandoffs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pending = Effect.fn("ContextHandoff.pending")(function* (threadId: ThreadId) {
    const [row] = yield* sql<Pending>`SELECT handoff_id AS id, provider_instance_id AS target
      FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${threadId}`;
    return row;
  });
  const stage = Effect.fn("ContextHandoff.stage")(function* (
    threadId: ThreadId,
    id: string,
    target: ProviderInstanceId,
    source: ProviderInstanceId | undefined,
  ) {
    // A provider selection made after a move must keep the fresh workspace
    // requirement, even when switching back to the previous provider.
    const fresh = source === undefined || isWorkspaceHandoff(yield* pending(threadId));
    if (!fresh && source === target) {
      yield* sql`DELETE FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${threadId}`;
    } else {
      yield* sql`INSERT INTO orchestration_v2_pending_context_handoffs (thread_id,handoff_id,provider_instance_id)
        VALUES (${threadId},${fresh ? workspacePrefix + id : id},${target}) ON CONFLICT(thread_id) DO UPDATE SET
        handoff_id=excluded.handoff_id,provider_instance_id=excluded.provider_instance_id`;
    }
  });

  // Only work already waiting on the outgoing instance may return to it.
  // Record this with the switch, before rotating the start effect pointer.
  const switchForRestart = Effect.fn("ContextHandoff.switchForRestart")(function* (
    threadId: ThreadId,
    id: string,
    target: ProviderInstanceId,
    source: ProviderInstanceId,
  ) {
    yield* stage(threadId, id, target, source);
    yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json=json_set(payload_json,'$.returnToOwner',${source})
      WHERE thread_id=${threadId} AND effect_type='provider-turn.wait' AND status='pending'
      AND effect_id IN (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}
         AND provider_instance_id=${source} AND status='queued')`;
  });
  const returnOwner = Effect.fn("ContextHandoff.returnOwner")(function* (
    threadId: ThreadId,
    id: string,
  ) {
    const [row] = yield* sql<{ target: ProviderInstanceId }>`SELECT r.provider_instance_id AS target
      FROM orchestration_v2_effect_outbox e JOIN orchestration_v2_projection_runs r ON r.run_id=e.effect_id
      WHERE e.thread_id=${threadId} AND e.effect_id=${id} AND e.effect_type='provider-turn.wait' AND e.status='pending'
      AND r.thread_id=e.thread_id AND r.provider_instance_id=json_extract(e.payload_json,'$.returnToOwner')`;
    return row?.target;
  });
  const isBusy = Effect.fn("ContextHandoff.isBusy")(function* (threadId: ThreadId) {
    const busy = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id=${threadId} AND status IN ('queued','preparing','starting','running')
      UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
        AND status IN ('pending','running') LIMIT 1`;
    return busy.length !== 0;
  });
  // The rejected turn is still active here. Stage history for the next
  // user send, without retrying the failed message or changing providers.
  const retireMissingClaudeSession = Effect.fn("ContextHandoff.retireMissingClaudeSession")(
    function* (
      threadId: ThreadId,
      eventId: string,
      instanceId: ProviderInstanceId,
      sessionId: string,
    ) {
      const [retired] =
        yield* sql`UPDATE provider_session_runtime SET resume_cursor_json=NULL,status='stopped'
      WHERE thread_id=${threadId} AND provider_name='claudeAgent' AND provider_instance_id=${instanceId}
      AND COALESCE(json_extract(resume_cursor_json,'$.resume'),json_extract(resume_cursor_json,'$.sessionId'))=${sessionId}
      RETURNING thread_id`;
      if (!retired) return false;
      yield* sql`DELETE FROM orchestration_v2_provider_returns WHERE thread_id=${threadId} AND provider_instance_id=${instanceId}`;
      const intent = yield* pending(threadId);
      if (!intent || intent.target === instanceId)
        yield* stage(threadId, eventId, instanceId, undefined);
      return true;
    },
  );
  // Claude can reject a resume during startup, before sendTurn checks the
  // binding. Only the handoff staged by this request owns that diagnosis.
  const missingClaudeFailure = Effect.fn("ContextHandoff.missingClaudeFailure")(function* (
    threadId: ThreadId,
    afterSequence: number,
  ) {
    const [row] = yield* sql<{
      detail: string;
    }>`SELECT json_extract(e.payload_json,'$.session.lastError') AS detail
        FROM orchestration_v2_pending_context_handoffs h
        JOIN orchestration_events e ON e.event_id=substr(h.handoff_id,${workspacePrefix.length + 1})
        WHERE h.thread_id=${threadId} AND substr(h.handoff_id,1,${workspacePrefix.length})=${workspacePrefix}
          AND e.aggregate_kind='thread' AND e.stream_id=h.thread_id AND e.sequence>${afterSequence}
          AND e.event_type='thread.session-set' AND json_extract(e.payload_json,'$.session.status')='error'
          AND json_extract(e.payload_json,'$.session.providerName')='claudeAgent'
          AND json_extract(e.payload_json,'$.session.providerInstanceId')=h.provider_instance_id
          AND json_type(e.payload_json,'$.session.lastError')='text'`;
    return row?.detail;
  });
  const schedule = Effect.fn("ContextHandoff.schedule")(function* (
    threadId: ThreadId,
    id: string,
    target: ProviderInstanceId,
    source: ProviderInstanceId | undefined,
  ) {
    if (yield* isBusy(threadId)) return false;
    yield* stage(threadId, id, target, source);
    return true;
  });

  const interrupted = Effect.fn("ContextHandoff.interrupted")(function* (
    threadId: ThreadId,
    runId: string,
  ) {
    const [row] = yield* sql<{
      identity: string;
      nativeThreadId: string;
      runId: string;
      instanceId: ProviderInstanceId;
    }>`SELECT b.identity_hash AS identity,b.run_id AS runId,b.provider_instance_id AS instanceId,
        json_extract(a.payload_json,'$.nativeThreadId') AS nativeThreadId
      FROM orchestration_v2_provider_returns b
      JOIN orchestration_v2_projection_runs r ON r.run_id=b.run_id AND r.thread_id=b.thread_id
        AND r.provider_instance_id=b.provider_instance_id AND r.status='interrupted'
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.status='interrupted'
      JOIN projection_turns t ON t.thread_id=b.thread_id AND t.turn_id=a.provider_turn_id AND t.state='interrupted'
        AND t.pending_message_id=json_extract(r.payload_json,'$.userMessageId')
      WHERE b.thread_id=${threadId} AND b.run_id=${runId} AND json_extract(a.payload_json,'$.nativeThreadId')!=''
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_pending_context_handoffs h WHERE h.thread_id=b.thread_id)`;
    return row;
  });

  // A failed or uncertain send cannot be a resume point. Even a successful
  // attempt must still identify the same visible user turn after replay.
  const lastSeen = Effect.fn("ContextHandoff.lastSeen")(function* (
    threadId: ThreadId,
    target: ProviderInstanceId,
  ) {
    const [row] = yield* sql<{
      runId: string;
      identity: string;
      nativeThreadId: string | null;
      position: number;
    }>`
      SELECT b.run_id AS runId,b.identity_hash AS identity,t.row_id AS position,
        json_extract(a.payload_json,'$.nativeThreadId') AS nativeThreadId
      FROM orchestration_v2_provider_returns b
      JOIN orchestration_v2_projection_runs r ON r.run_id=b.run_id
        AND r.thread_id=b.thread_id AND r.provider_instance_id=b.provider_instance_id AND r.status='completed'
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.status='completed'
      JOIN projection_turns t ON t.thread_id=r.thread_id AND t.turn_id=a.provider_turn_id
        AND t.pending_message_id=json_extract(r.payload_json,'$.userMessageId') AND t.state='completed'
      WHERE b.thread_id=${threadId} AND b.provider_instance_id=${target}
      ORDER BY a.attempt_ordinal DESC LIMIT 1`;
    return row;
  });
  const invalidate = (threadId: ThreadId) =>
    sql`DELETE FROM orchestration_v2_provider_returns WHERE thread_id=${threadId}`;

  // Replace the previous pointer at the same boundary as the provider send.
  // Until this attempt completes, the table cannot yield a resumable session.
  const remember = Effect.fn("ContextHandoff.remember")(function* (
    threadId: ThreadId,
    target: ProviderInstanceId,
    runId: string,
    identity: string | undefined,
    previousRunId: string | undefined,
  ) {
    const [old] = yield* sql<{ run_id: string }>`DELETE FROM orchestration_v2_provider_returns
      WHERE thread_id=${threadId} AND provider_instance_id=${target} RETURNING run_id`;
    if (previousRunId !== undefined && old?.run_id !== previousRunId) return false;
    if (identity !== undefined)
      yield* sql`INSERT INTO orchestration_v2_provider_returns
      (thread_id,provider_instance_id,run_id,identity_hash) VALUES (${threadId},${target},${runId},${identity})`;
    return true;
  });
  const startFresh = Effect.fn("ContextHandoff.startFresh")(function* (
    threadId: ThreadId,
    runId: string,
  ) {
    yield* invalidate(threadId);
    yield* sql`DELETE FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${threadId}`;
    yield* sql`INSERT INTO orchestration_v2_context_boundaries(thread_id,run_id,previous_turn_id)
      VALUES(${threadId},${runId},(SELECT turn_id FROM projection_turns
        WHERE thread_id=${threadId} AND turn_id IS NOT NULL ORDER BY row_id DESC LIMIT 1))`;
  });
  // An explicit fork of an earlier reply can see that reply's own context.
  // A live handoff or side chat must obey even a boundary with no reply yet.
  const boundary = Effect.fn("ContextHandoff.boundary")(function* (
    threadId: ThreadId,
    through: number | null,
  ) {
    const [row] = yield* sql<{ position: number | null }>`
      SELECT MAX(CASE WHEN b.previous_turn_id IS NULL THEN 0 ELSE COALESCE(t.row_id,9007199254740991) END) AS position
      FROM orchestration_v2_context_boundaries b
      LEFT JOIN projection_turns t ON t.thread_id=b.thread_id AND t.turn_id=b.previous_turn_id
      WHERE b.thread_id=${threadId} AND (${through} IS NULL OR t.row_id IS NULL OR t.row_id<${through})`;
    return row?.position ?? null;
  });
  const restoreAfterRewind = Effect.fn("ContextHandoff.restoreAfterRewind")(function* (
    threadId: ThreadId,
    eventId: string,
  ) {
    const removed =
      yield* sql`DELETE FROM orchestration_v2_context_boundaries AS b WHERE thread_id=${threadId}
      AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r JOIN projection_thread_messages m
        ON m.thread_id=r.thread_id AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
        WHERE r.run_id=b.run_id AND r.thread_id=b.thread_id) RETURNING run_id`;
    if (!removed.length) return;
    const [owner] = yield* sql<{ instanceId: ProviderInstanceId }>`
      SELECT json_extract(model_selection_json,'$.instanceId') AS instanceId FROM projection_threads WHERE thread_id=${threadId}`;
    if (owner) yield* stage(threadId, eventId, owner.instanceId, undefined);
  });
  const readExchanges = Effect.fn("ContextHandoff.readExchanges")(function* (
    threadId: ThreadId,
    restartId: string | null,
    through: number | null,
    includeInherited = true,
    live = false,
    handoffTurnId?: TurnId,
  ) {
    // Read from the visible projection after any rollback, and bound each
    // column in SQLite. Never include tool payloads, attachments or queued text.
    // A code point beyond the limit distinguishes an exact fit from a cut.
    const after = yield* boundary(threadId, live ? null : through);
    const readLimit = PROVIDER_HISTORY_TEXT_LIMIT + 1;
    // Include acknowledged steers only while both the original prompt and
    // the follow-up still belong to a completed turn or a prior attempt of
    // this explicit restart. Idle switches never share interrupted prompts.
    const exchanges = yield* sql<ProviderHistoryExchange & { position: number }>`WITH steers AS (
      SELECT e.event_sequence, m.turn_id, COALESCE(json_extract(prior.payload_json,'$.userMessageId'),json_extract(r.payload_json,'$.userMessageId')) AS original,
        substr(m.text,1,${readLimit}) AS body
      FROM orchestration_v2_effect_outbox e
      JOIN orchestration_v2_projection_runs r ON r.run_id=json_extract(e.payload_json,'$.runId')
        AND r.thread_id=e.thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts prior ON prior.run_id=${restartId}
        AND prior.run_id=r.run_id AND prior.thread_id=r.thread_id AND prior.status='superseded'
        AND prior.provider_turn_id=json_extract(e.payload_json,'$.turnId')
      JOIN projection_thread_messages m ON m.thread_id=e.thread_id
        AND m.message_id=json_extract(e.payload_json,'$.messageId') AND m.role='user'
        AND m.turn_id=json_extract(e.payload_json,'$.turnId')
      WHERE e.thread_id=${threadId} AND e.status='succeeded' AND e.effect_type='provider-turn.steer'
        AND (r.status='completed' OR prior.run_id IS NOT NULL OR
          m.turn_id=${handoffTurnId ?? null})
        AND json_extract(e.payload_json,'$.unread') IS NULL
        AND m.text <> ''
        AND (${through} IS NULL OR EXISTS (SELECT 1 FROM projection_turns visible
          WHERE visible.thread_id=e.thread_id AND visible.turn_id=m.turn_id AND visible.row_id <= ${through}))
      ORDER BY e.event_sequence DESC LIMIT ${PROVIDER_HISTORY_EXCHANGE_LIMIT}
    )
    SELECT t.row_id AS position, substr(u.text || COALESCE((
      SELECT char(10) || group_concat(body,char(10) ORDER BY event_sequence)
      FROM steers WHERE turn_id=t.turn_id AND original=t.pending_message_id
    ),''),1,${readLimit}) AS prompt, substr(a.text,1,${readLimit}) AS answer
      FROM projection_turns t
      LEFT JOIN projection_thread_messages u ON u.thread_id=t.thread_id AND u.message_id=t.pending_message_id AND u.role='user'
      LEFT JOIN orchestration_v2_projection_run_attempts replaced ON replaced.thread_id=t.thread_id
        AND replaced.provider_turn_id=t.turn_id AND replaced.status='superseded'
        AND json_extract(replaced.payload_json,'$.userMessageId')=t.pending_message_id
      LEFT JOIN projection_thread_messages a ON replaced.run_id IS NULL AND a.thread_id=t.thread_id AND a.message_id=t.assistant_message_id AND a.role='assistant' AND a.is_streaming=0 AND t.state='completed'
      WHERE t.thread_id=${threadId} AND t.row_id > ${after ?? 0} AND (u.text <> '' OR a.text <> '')
        AND (${through} IS NULL OR t.row_id <= ${through})
        AND (((t.state='completed' OR t.row_id=${through}) AND replaced.run_id IS NULL) OR replaced.run_id=${restartId})
      ORDER BY t.row_id DESC LIMIT ${PROVIDER_HISTORY_EXCHANGE_LIMIT}`;
    const remaining = PROVIDER_HISTORY_EXCHANGE_LIMIT - exchanges.length;
    if (after !== null || !includeInherited || !remaining) return exchanges;
    // Oldest context comes from the immutable parent snapshot. Position -1
    // keeps it out of the incremental history of a resumed native session.
    const inherited = yield* sql<
      ProviderHistoryExchange & { position: number }
    >`SELECT -1 AS position,
      json_extract(item.value,'$.prompt') AS prompt, json_extract(item.value,'$.answer') AS answer
      FROM orchestration_v2_thread_forks f, json_each(f.history_json) item
      WHERE f.thread_id=${threadId} ORDER BY item.key LIMIT ${remaining}`;
    return [...exchanges, ...inherited];
  });
  // Resolve a requested turn or the latest stable one for a side chat in
  // one indexed read. Fetch only the visible exchanges through that point.
  const forkHistory = Effect.fn("ContextHandoff.forkHistory")(function* (
    threadId: ThreadId,
    requested: TurnId | null,
  ) {
    const after = requested === null ? yield* boundary(threadId, null) : null;
    const [turn] = yield* sql<{
      position: number;
      turnId: string;
    }>`SELECT t.row_id AS position, t.turn_id AS turnId FROM projection_turns t
      WHERE t.thread_id=${threadId} AND t.row_id>${after ?? 0} AND t.turn_id IS NOT NULL ${requested === null ? sql`` : sql`AND t.turn_id=${requested}`}
        AND t.state IN ('completed','interrupted','error')
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts a
          WHERE a.thread_id=t.thread_id AND a.provider_turn_id=t.turn_id
            AND a.status IN ('superseded','rolled_back')
            AND json_extract(a.payload_json,'$.userMessageId')=t.pending_message_id)
      ORDER BY t.row_id DESC LIMIT 1`;
    if (!turn && requested !== null) return undefined;
    const exchanges: ProviderHistoryExchange[] = [];
    if (!turn) {
      // During the first turn the provider has no stable native fork point.
      // Only include text already visible in this thread and its inherited context.
      const digest =
        yield* sql<ProviderHistoryExchange>`SELECT substr(u.text,1,${PROVIDER_HISTORY_TEXT_LIMIT + 1}) AS prompt,
        substr(a.text,1,${PROVIDER_HISTORY_TEXT_LIMIT + 1}) AS answer FROM projection_turns t
        JOIN projection_thread_messages u ON u.thread_id=t.thread_id AND u.message_id=t.pending_message_id AND u.role='user'
        LEFT JOIN projection_thread_messages a ON a.thread_id=t.thread_id AND a.message_id=t.assistant_message_id AND a.role='assistant'
        WHERE t.thread_id=${threadId} AND t.row_id>${after ?? 0} AND t.state='running' AND u.text <> ''
        ORDER BY t.row_id DESC LIMIT 1`;
      exchanges.push(...digest);
    }
    exchanges.push(
      ...(yield* readExchanges(threadId, null, turn?.position ?? 0, true, requested === null)),
    );
    return {
      turnId: turn ? TurnId.make(turn.turnId) : null,
      history: exchanges.slice(0, PROVIDER_HISTORY_EXCHANGE_LIMIT).map(({ prompt, answer }) => ({
        prompt: boundHistoryText(prompt),
        answer: boundHistoryText(answer),
      })),
    };
  });
  const rememberNativeReply = Effect.fn("ContextHandoff.rememberNativeReply")(function* (
    threadId: ThreadId,
    turnId: TurnId,
    point: NativeForkPoint,
  ) {
    // The return pointer identifies the instance and workspace at send time.
    // Do not infer the session from whichever provider owns the thread later.
    yield* sql`INSERT OR IGNORE INTO orchestration_v2_native_fork_points
      (thread_id,turn_id,run_id,identity_hash,session_id,message_id,session_file)
      SELECT a.thread_id,a.provider_turn_id,a.run_id,b.identity_hash,${point.sessionId},${point.messageId},${point.sessionFile ?? null}
      FROM orchestration_v2_projection_run_attempts a JOIN orchestration_v2_provider_returns b
        ON b.thread_id=a.thread_id AND b.run_id=a.run_id
      WHERE a.thread_id=${threadId} AND a.provider_turn_id=${turnId}
        AND a.status IN ('running','completed') AND json_extract(a.payload_json,'$.nativeThreadId')=${point.sessionId}
      UNION ALL
      -- A provider wake has no delivery of its own. Accept only the immediately
      -- preceding completed reply in the same provider instance and session.
      SELECT a.thread_id,a.provider_turn_id,a.run_id,p.identity_hash,p.session_id,p.message_id,NULL
      FROM orchestration_v2_projection_run_attempts a
      JOIN orchestration_v2_projection_runs wake ON wake.run_id=a.run_id AND wake.thread_id=a.thread_id
      JOIN orchestration_v2_projection_runs prev ON prev.thread_id=wake.thread_id
        AND prev.ordinal=wake.ordinal-1 AND prev.provider_instance_id=wake.provider_instance_id
      JOIN orchestration_v2_native_fork_points p ON p.thread_id=prev.thread_id AND p.run_id=prev.run_id
      WHERE a.thread_id=${threadId} AND a.provider_turn_id=${turnId}
        AND a.status IN ('running','completed') AND json_extract(a.payload_json,'$.nativeThreadId')=${point.sessionId}
        AND json_type(wake.payload_json,'$.backgroundWake')='object'
        AND prev.status='completed' AND json_type(prev.payload_json,'$.backgroundWake') IS NULL
        AND p.session_id=${point.sessionId} AND p.message_id=${point.messageId} AND p.session_file IS NULL`;
  });
  const saveFork = Effect.fn("ContextHandoff.saveFork")(function* (
    threadId: ThreadId,
    stored: typeof StoredForkSource.Type,
    history: ReadonlyArray<ProviderHistoryExchange>,
    eventId: string,
    instanceId: ProviderInstanceId,
  ) {
    const source = "sideChatOf" in stored ? stored.sideChatOf : stored;
    yield* sql`INSERT INTO orchestration_v2_thread_forks (thread_id,source_json,history_json,native_source_json)
      VALUES (${threadId},${encodeSource(stored)},${encodeHistory(history)},(
        SELECT json_object('sessionId',p.session_id,'messageId',p.message_id,'sessionFile',p.session_file,'identity',p.identity_hash,
          'handoffId',${workspacePrefix + eventId})
        FROM orchestration_v2_native_fork_points p
        JOIN orchestration_v2_projection_runs r ON r.run_id=p.run_id AND r.thread_id=p.thread_id
        JOIN projection_turns t ON t.thread_id=p.thread_id AND t.turn_id=p.turn_id
          AND (t.pending_message_id=json_extract(r.payload_json,'$.userMessageId')
            OR (t.pending_message_id IS NULL AND json_type(r.payload_json,'$.backgroundWake')='object'
              AND t.assistant_message_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM projection_thread_messages m WHERE m.thread_id=t.thread_id
                  AND m.turn_id=t.turn_id AND m.role='assistant')))
        WHERE p.thread_id=${source.threadId} AND p.turn_id=${source.turnId}
          AND r.provider_instance_id=${instanceId} AND r.status='completed' AND t.state='completed'
      ))`;
    yield* stage(threadId, eventId, instanceId, undefined);
  });
  const prepare = Effect.fn("ContextHandoff.prepare")(function* (
    threadId: ThreadId,
    input: string,
    restart?: { runId: string; ordinal: number },
    handoffTurnId?: TurnId,
  ) {
    const intent = yield* pending(threadId);
    if (!intent) return undefined;
    // A handoff often interrupts the first turn before it produces a reply.
    // Only its own continuation can read that unfinished user request.
    const [sourceTurn] =
      handoffTurnId && isWorkspaceHandoff(intent)
        ? yield* sql<{ position: number }>`SELECT row_id AS position FROM projection_turns
        WHERE thread_id=${threadId} AND turn_id=${handoffTurnId} AND state IN ('completed','interrupted')`
        : [];
    const exchanges = yield* readExchanges(
      threadId,
      restart?.runId ?? null,
      sourceTurn?.position ?? null,
      true,
      !!sourceTurn,
      sourceTurn ? handoffTurnId : undefined,
    );
    const history = selectHistory(input, exchanges);
    const consume = history !== undefined || exchanges.length === 0;
    const freshWorkspace = isWorkspaceHandoff(intent);
    const previous =
      consume && !freshWorkspace ? yield* lastSeen(threadId, intent.target) : undefined;
    const returnTo: ProviderReturn | undefined = previous?.nativeThreadId
      ? {
          identity: previous.identity,
          runId: previous.runId,
          nativeThreadId: previous.nativeThreadId,
          history: selectHistory(
            input,
            exchanges.filter((exchange) => exchange.position > previous.position),
          ),
        }
      : undefined;
    const [source] = restart
      ? yield* sql<{ instanceId: ProviderInstanceId; nativeThreadId: string | null }>`
      SELECT provider_instance_id AS instanceId,json_extract(payload_json,'$.nativeThreadId') AS nativeThreadId
      FROM orchestration_v2_projection_run_attempts WHERE thread_id=${threadId}
        AND run_id=${restart.runId} AND attempt_ordinal=${restart.ordinal - 1} AND status='superseded'`
      : [];
    // A slash command or long prompt may have deferred the handoff.
    // A native copy of the parent would omit subsequent work in the child.
    const [storedFork] =
      freshWorkspace && consume && !restart && exchanges.every((exchange) => exchange.position < 0)
        ? yield* sql<
            Omit<NativeForkSource, "sessionFile"> & { sessionFile: string | null }
          >`SELECT json_extract(native_source_json,'$.sessionFile') AS sessionFile, json_extract(native_source_json,'$.sessionId') AS sessionId,
          json_extract(native_source_json,'$.messageId') AS messageId,
          json_extract(native_source_json,'$.identity') AS identity
        FROM orchestration_v2_thread_forks WHERE thread_id=${threadId}
          AND json_extract(native_source_json,'$.handoffId')=${intent.id}`
        : [];
    const nativeFork = storedFork
      ? {
          sessionId: storedFork.sessionId,
          messageId: storedFork.messageId,
          identity: storedFork.identity,
          ...(storedFork.sessionFile ? { sessionFile: storedFork.sessionFile } : {}),
        }
      : undefined;
    // Both the full and incremental history use a prefix of these rows,
    // newest first. Keep positions separate from the provider's text input.
    const positions = exchanges
      .filter((row) => row.prompt || row.answer)
      .map((row) => row.position);
    return { ...intent, positions, history, consume, returnTo, source, freshWorkspace, nativeFork };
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
  return {
    startFresh,
    restoreAfterRewind,
    isBusy,
    readExchanges,
    forkHistory,
    interrupted,
    rememberNativeReply,
    saveFork,
    pending,
    pendingWorkspace: (threadId: ThreadId) =>
      pending(threadId).pipe(Effect.map(isWorkspaceHandoff)),
    retireMissingClaudeSession,
    missingClaudeFailure,
    schedule,
    switchForRestart,
    returnOwner,
    prepare,
    consume,
    invalidate,
    remember,
  };
});
