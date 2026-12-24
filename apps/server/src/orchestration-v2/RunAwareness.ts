import type { ThreadId, OrchestrationV2RunStatus } from "@notcodex/contracts";
import type { AgentAwarenessRun } from "@notcodex/shared/agentAwareness";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { stillDelegated } from "./DelegatedFollowUp.ts";

// A thread can outlive its assignment. Select the executing run first.
// A reordered queue can finish in a different order from its launch IDs.
// The completion receipt may have been consumed before the relay catches up.
export const awarenessRunQuery = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{
    localParent: ThreadId | null;
    runId: string;
    completedAt: string | null;
    status: OrchestrationV2RunStatus;
    delegated: number | null;
    stopped: number;
    wake: number;
  }>`
    WITH chosen AS (
      SELECT run_id,thread_id,status,provider_instance_id,requested_at,completed_at,
        json_extract(payload_json,'$.backgroundWake.taskIds') AS tasks
      FROM orchestration_v2_projection_runs r
      WHERE thread_id=${threadId} AND status NOT IN ('queued','preparing','rolled_back')
        AND (status!='cancelled' OR EXISTS(SELECT 1 FROM orchestration_v2_projection_run_attempts a WHERE a.run_id=r.run_id))
      ORDER BY status IN ('starting','running','waiting') DESC,coalesce(completed_at,requested_at) DESC,ordinal DESC LIMIT 1
    ), origins AS (
      SELECT run_id FROM chosen WHERE tasks IS NULL
      UNION ALL
      -- A notification can cover several jobs. Every job must resolve to
      -- a delegated turn on the same provider before we suppress an alert.
      -- Match the partial task index, then accept only launches. A time range
      -- alone sorts unrelated activity for every job in the notification.
      SELECT (SELECT a.run_id FROM orchestration_v2_projection_run_attempts a
        WHERE a.thread_id=r.thread_id AND a.provider_instance_id=r.provider_instance_id
          AND a.provider_turn_id=(SELECT t.turn_id FROM projection_thread_activities t INDEXED BY idx_thread_task_titles
            WHERE t.thread_id=r.thread_id AND t.kind IN ('task.started','task.progress') AND t.kind='task.started'
            AND CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json,'$.taskId') END=job.value
            AND t.created_at<=r.requested_at
            ORDER BY t.sequence DESC,t.created_at DESC,t.activity_id DESC LIMIT 1)
        ORDER BY a.rowid DESC LIMIT 1)
      FROM chosen r,json_each(r.tasks) job
    ), ownership AS (
      SELECT CASE WHEN i.run_id IS NOT NULL THEN 1 ELSE local END AS delegated,
        CASE WHEN local AND i.run_id IS NULL THEN owner.thread_id END AS parent
      FROM (
        SELECT o.run_id,
          (e.command_id GLOB 'delegate-*' AND json_valid(e.metadata_json)
            AND json_type(e.metadata_json,'$.delegatedTask')='object' AND ${stillDelegated(sql)}) IS TRUE AS local,
          CASE WHEN json_valid(e.metadata_json) THEN json_extract(e.metadata_json,'$.delegatedTask.parentThreadId') END AS parent_id,
          CASE WHEN json_valid(e.metadata_json) THEN json_extract(e.metadata_json,'$.delegatedTask.parentRunId') END AS parent_run
        FROM origins o LEFT JOIN orchestration_events e ON e.event_id=o.run_id AND e.stream_id=${threadId}
      ) origin
      LEFT JOIN peer_received_tasks i ON i.run_id=origin.run_id AND i.thread_id=${threadId}
        AND i.live_owner_task IS NULL AND i.detached=0
      LEFT JOIN orchestration_v2_projection_runs owner ON owner.run_id=origin.parent_run
        AND owner.thread_id=origin.parent_id AND owner.status!='rolled_back'
    ), route AS (
      SELECT min(delegated) AS delegated,
        CASE WHEN count(parent)=count(*) AND min(parent)=max(parent) THEN min(parent) END AS parent
      FROM ownership
    )
    SELECT r.run_id AS runId,r.completed_at AS completedAt,r.status,r.tasks IS NOT NULL AS wake,
      route.delegated,route.parent AS localParent,
      EXISTS(SELECT 1 FROM orchestration_events s INDEXED BY idx_awareness_stops
       WHERE s.aggregate_kind='thread' AND s.stream_id=r.thread_id AND s.sequence>start.sequence
         AND s.event_type IN ('thread.session-stop-requested','thread.turn-interrupt-requested')
         AND json_extract(s.payload_json,'$.queuedMessageId') IS NULL
         AND coalesce(json_extract(s.payload_json,'$.runId'),r.run_id)=r.run_id) AS stopped
    FROM chosen r CROSS JOIN route LEFT JOIN orchestration_events start ON start.event_id=r.run_id AND start.stream_id=r.thread_id`;

export const readAwarenessRun = Effect.fn("RunAwareness.read")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  monitorActive: boolean,
) {
  const [row] = yield* awarenessRunQuery(sql, threadId);
  if (!row) return null;
  return {
    localParent: row.localParent,
    runId: row.runId,
    completedAt: row.completedAt,
    status: row.status,
    delegated: !!row.delegated,
    stopRequested: !!row.stopped,
    monitoring: !!row.wake && monitorActive,
  } satisfies AgentAwarenessRun & { localParent: ThreadId | null };
});
