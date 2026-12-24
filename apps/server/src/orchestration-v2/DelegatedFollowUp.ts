import type {
  DelegatedTaskOrigin,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

// Every ownership query aliases the immutable launch event as e.
export const stillDelegated = (sql: SqlClient.SqlClient) => sql`NOT EXISTS
  (SELECT 1 FROM orchestration_v2_detached_task_runs detached WHERE detached.run_id=e.event_id)`;

export const parentStopped = (
  sql: SqlClient.SqlClient,
) => sql`EXISTS (SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread'
          AND stop.stream_id=json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')
          AND stop.sequence>e.sequence
          AND (stop.event_type IN ('thread.session-stop-requested','thread.deleted')
            OR (stop.event_type='thread.turn-interrupt-requested' AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL)))`;

// Look up one child by its newest run. Filtering by ownership before LIMIT
// would let a send reach past an intervening user turn or another parent.
export const followUpSource = Effect.fn("DelegatedFollowUp.source")(function* (
  sql: SqlClient.SqlClient,
  child: ThreadId,
  parent: ThreadId,
  instance: ProviderInstanceId,
  runningOnly = false,
) {
  const [row] = yield* sql<{
    runId: RunId;
    turnId: TurnId | null;
    role: DelegatedTaskOrigin["role"];
    childInstance: ProviderInstanceId;
    unread: number;
    busy: number;
  }>`SELECT r.run_id AS runId, a.provider_turn_id AS turnId,
       json_extract(e.metadata_json,'$.delegatedTask.role') AS role,
       json_extract(r.payload_json,'$.providerInstanceId') AS childInstance,
       EXISTS(SELECT 1 FROM orchestration_v2_projection_runs work
         WHERE work.thread_id=r.thread_id AND work.status IN ('starting','running','preparing','queued')) AS busy,
       EXISTS(SELECT 1 FROM orchestration_v2_pending_task_notices n
         WHERE n.child_thread_id=r.thread_id) AS unread
     FROM orchestration_v2_projection_runs r
     JOIN orchestration_events e ON e.event_id=r.run_id AND e.stream_id=r.thread_id
     LEFT JOIN orchestration_v2_projection_run_attempts a
       ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId') AND a.run_id=r.run_id AND a.status='running'
     WHERE r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs
         WHERE thread_id=${child} ${runningOnly ? sql`AND status='running'` : sql``} ORDER BY ordinal DESC LIMIT 1)
       ${
         runningOnly
           ? sql`AND a.provider_turn_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread'
           AND stop.stream_id=e.stream_id AND stop.sequence>e.sequence
           AND (stop.event_type='thread.session-stop-requested' OR
             (stop.event_type='thread.turn-interrupt-requested' AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL
               AND COALESCE(json_extract(stop.payload_json,'$.turnId'),a.provider_turn_id)=a.provider_turn_id
               AND COALESCE(json_extract(stop.payload_json,'$.runId'),r.run_id)=r.run_id)))`
           : sql``
       }
       AND r.status NOT IN ('rolled_back','waiting') AND ${stillDelegated(sql)}
       AND (r.status NOT IN ('starting','running','preparing','queued') OR NOT ${parentStopped(sql)})
       AND e.event_type='thread.turn-start-requested' AND e.command_id GLOB 'delegate-*'
       AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${parent}
       AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=${instance}
       AND NOT EXISTS (SELECT 1 FROM orchestration_events newer
         WHERE newer.aggregate_kind='thread' AND newer.stream_id IN (${parent},${child})
           AND newer.sequence>e.sequence AND (newer.event_type IN ('thread.deleted','thread.created','thread.reverted')
             OR (newer.event_type='thread.meta-updated' AND json_extract(newer.payload_json,'$.workspaceMove') IS NOT NULL)))`;
  return row;
});
