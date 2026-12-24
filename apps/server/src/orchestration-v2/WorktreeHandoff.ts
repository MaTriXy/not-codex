import type {
  MessageId,
  OrchestrationThread,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export interface ProviderCaller {
  readonly runId: RunId;
  readonly turnId: TurnId;
  readonly instanceId: ProviderInstanceId;
  readonly projectRoot: string;
  readonly isCurrent: (thread: OrchestrationThread) => boolean;
}
export interface WorktreeHandoff extends ProviderCaller {
  readonly branch: string;
  readonly messageId: MessageId;
}

// Store the notice in the transcript. Only the provider receives the fixed
// instruction. A tool argument or a saved legacy prompt cannot replace it.
export const worktreeResumeNotice = "Resumed thread in the new worktree.";
export const worktreeResumeInstruction =
  "Handoff succeeded. You're in the new worktree. If work remains, continue here. Otherwise, confirm the move and stop.";

export const providerCallerQuery = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  purpose?: "organization",
) => {
  // Send now cancels the queued run. Only the successful delivery to this
  // attempt lets its owner organize the thread past that cancelled run.
  const ownsLatest =
    purpose === "organization"
      ? sql`r.status='running' AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs later
          WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal AND (
            later.status!='cancelled' OR NOT EXISTS (
              SELECT 1 FROM orchestration_v2_effect_outbox sent
              WHERE sent.thread_id=r.thread_id AND sent.event_sequence>start.event_sequence
                AND sent.effect_type='provider-turn.steer' AND sent.status='succeeded'
                AND json_extract(sent.payload_json,'$.promotedRunId')=later.run_id
                AND json_extract(sent.payload_json,'$.runId')=r.run_id
                AND json_extract(sent.payload_json,'$.turnId')=a.provider_turn_id
            )
          )
        )`
      : sql`r.ordinal=(SELECT MAX(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id=${threadId})`;
  return sql<{
    runId: RunId;
    turnId: TurnId;
    instanceId: ProviderInstanceId;
    status: string;
    stopped: number;
  }>`SELECT r.run_id AS runId, a.provider_turn_id AS turnId,
        a.provider_instance_id AS instanceId, r.status,
        EXISTS(SELECT 1 FROM orchestration_events e INDEXED BY idx_awareness_stops
          WHERE e.aggregate_kind='thread' AND e.stream_id=r.thread_id AND e.sequence>start.event_sequence
          AND e.event_type IN ('thread.session-stop-requested','thread.turn-interrupt-requested')
          AND (e.event_type='thread.session-stop-requested' OR (
            json_extract(e.payload_json,'$.queuedMessageId') IS NULL
            AND COALESCE(json_extract(e.payload_json,'$.turnId'),a.provider_turn_id)=a.provider_turn_id
            AND COALESCE(json_extract(e.payload_json,'$.runId'),r.run_id)=r.run_id
          ))) AS stopped
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
      JOIN orchestration_v2_effect_outbox start ON start.effect_id=r.run_id
        AND (start.effect_type='provider-turn.start' OR
          (start.effect_type='provider-turn.interrupted' AND r.status='interrupted'))
        AND start.status='succeeded'
      WHERE r.thread_id=${threadId} AND a.provider_turn_id IS NOT NULL
        AND ${ownsLatest}
      ORDER BY a.attempt_ordinal DESC LIMIT 1`;
};

// Capture the actual caller before Git starts. The latest attempt can change
// without the run ID changing. A Stop can commit before the provider replies.
export const makeProviderCaller = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("ProviderCaller.current")(function* (
    threadId: ThreadId,
    purpose?: "organization",
  ) {
    const [caller] = yield* providerCallerQuery(sql, threadId, purpose);
    return caller;
  });
});
