import type { DelegatedTaskOrigin, ProviderInstanceId, RunId, ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

// Look up one child by its newest run. Filtering by ownership before LIMIT
// would let a send reach past an intervening user turn or another parent.
export const followUpSource = Effect.fn("DelegatedFollowUp.source")(function* (
  sql: SqlClient.SqlClient,
  child: ThreadId,
  parent: ThreadId,
  instance: ProviderInstanceId,
) {
  const [row] = yield* sql<{
    runId: RunId;
    role: DelegatedTaskOrigin["role"];
    childInstance: ProviderInstanceId;
    unread: number;
  }>`SELECT r.run_id AS runId,
       json_extract(e.metadata_json,'$.delegatedTask.role') AS role,
       json_extract(r.payload_json,'$.providerInstanceId') AS childInstance,
       EXISTS(SELECT 1 FROM orchestration_v2_pending_task_notices n
         WHERE n.child_thread_id=r.thread_id) AS unread
     FROM orchestration_v2_projection_runs r
     JOIN orchestration_events e ON e.event_id=r.run_id AND e.stream_id=r.thread_id
     WHERE r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs
         WHERE thread_id=${child} ORDER BY ordinal DESC LIMIT 1)
       AND r.status IN ('completed','failed','interrupted','cancelled')
       AND e.event_type='thread.turn-start-requested' AND e.command_id GLOB 'delegate-*'
       AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${parent}
       AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=${instance}
       AND NOT EXISTS (SELECT 1 FROM orchestration_events newer
         WHERE newer.aggregate_kind='thread' AND newer.stream_id IN (${parent},${child})
           AND newer.sequence>e.sequence AND (newer.event_type IN ('thread.deleted','thread.created','thread.reverted')
             OR (newer.event_type='thread.meta-updated' AND json_extract(newer.payload_json,'$.workspaceMove') IS NOT NULL)))`;
  return row;
});
