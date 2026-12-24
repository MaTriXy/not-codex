import type { EventId, ProviderInstanceId, RunId, ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { stillDelegated } from "./DelegatedFollowUp.ts";

// The chosen row supplies the notification time, provider, thread and job IDs.
// Keep null rows so an unknown job prevents the entire wake from being claimed.
export const wakeOrigins = (sql: SqlClient.SqlClient) => sql`
      -- Match the partial task index, then accept only launches. A time range
      -- alone sorts unrelated activity for every job in the notification.
      SELECT (SELECT a.run_id FROM orchestration_v2_projection_run_attempts a
        WHERE a.thread_id=r.thread_id AND a.provider_instance_id=r.provider_instance_id
          AND a.provider_turn_id=(SELECT t.turn_id FROM projection_thread_activities t INDEXED BY idx_thread_task_titles
            WHERE t.thread_id=r.thread_id AND t.kind IN ('task.started','task.progress') AND t.kind='task.started'
            AND CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json,'$.taskId') END=job.value
            AND t.created_at<=r.requested_at
            ORDER BY t.sequence DESC,t.created_at DESC,t.activity_id DESC LIMIT 1)
        ORDER BY a.rowid DESC LIMIT 1) AS run_id
      FROM chosen r,json_each(r.tasks) job`;

// A background run has a distinct interrupt target but inherits its launch.
export const launchRunId = (sql: SqlClient.SqlClient) =>
  sql`coalesce(json_extract(r.payload_json,'$.backgroundWake.delegatedFromRunId'),r.run_id)`;

export const delegatedWakeLaunches = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  eventId: EventId,
  instanceId: ProviderInstanceId,
  requestedAt: string,
) => sql<{ runId: RunId; parent: ThreadId; sequence: number }>`
    WITH chosen AS (
      SELECT stream_id AS thread_id, ${instanceId} AS provider_instance_id, ${requestedAt} AS requested_at,
        json_extract(payload_json,'$.backgroundWake.taskIds') AS tasks
      FROM orchestration_events WHERE event_id=${eventId} AND stream_id=${threadId}
    ), origins AS MATERIALIZED (${wakeOrigins(sql)})
    SELECT e.event_id AS runId, owner.thread_id AS parent, e.sequence
    FROM origins o
    -- Drive point lookups from the jobs, never from the complete thread history.
    CROSS JOIN orchestration_v2_projection_runs r ON r.run_id=o.run_id AND r.thread_id=${threadId}
      AND r.status!='rolled_back'
    CROSS JOIN orchestration_events e ON e.stream_id=r.thread_id
      AND e.event_id=${launchRunId(sql)}
    CROSS JOIN orchestration_v2_projection_runs owner
      ON owner.run_id=json_extract(e.metadata_json,'$.delegatedTask.parentRunId')
      AND owner.thread_id=json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')
      AND owner.status!='rolled_back'
    WHERE e.event_type='thread.turn-start-requested' AND e.command_id GLOB 'delegate-*'
      AND json_valid(e.metadata_json) AND ${stillDelegated(sql)}`;

// Capture the launch while projecting the wake. A later job can reuse its
// ID, even with the same timestamp. A wake can itself start another job.
export const delegatedWakeSource = Effect.fn("WakeOrigins.delegatedSource")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  eventId: EventId,
  instanceId: ProviderInstanceId,
  requestedAt: string,
  jobCount: number,
) {
  if (!threadId.startsWith("task-") || jobCount === 0) return;
  const launches = yield* delegatedWakeLaunches(sql, threadId, eventId, instanceId, requestedAt);
  const first = launches[0];
  if (!first || launches.length !== jobCount || launches.some((row) => row.parent !== first.parent))
    return;
  // A stop must follow every launch represented in this notification.
  return launches.reduce((latest, row) => (row.sequence > latest.sequence ? row : latest)).runId;
});
