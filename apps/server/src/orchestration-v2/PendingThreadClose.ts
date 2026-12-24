import type { CommandId, ThreadId } from "@notcodex/contracts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

export interface PendingThreadClose {
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly action: "archive" | "settle";
}

export const canCloseThread = Effect.fn("PendingThreadClose.canCloseThread")(function* (
  query: ProjectionSnapshotQueryShape,
  threadId: ThreadId,
) {
  const current = yield* query.getThreadShellById(threadId);
  if (Option.isNone(current)) return false;
  const thread = current.value;
  return (
    !thread.archivedAt &&
    !thread.backgroundLiveness &&
    !thread.session?.activeTurnId &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    thread.session?.status !== "starting" &&
    thread.session?.status !== "running" &&
    !query.getBackgroundWait?.(threadId)
  );
});

// Evaluate the original attempt and events after the request. A delegated
// completion can wake the parent without replacing the user's instructions.
export const closeState = Effect.fn("PendingThreadClose.state")(function* (
  sql: SqlClient.SqlClient,
  request: PendingThreadClose,
) {
  const now = yield* Clock.currentTimeMillis;
  const [row] = yield* sql<{ status: string; waiting: number }>`
   SELECT r.status, (
     EXISTS(SELECT 1 FROM orchestration_v2_pending_task_notices n WHERE n.parent_thread_id=q.thread_id)
     OR EXISTS(SELECT 1 FROM peer_outgoing_tasks p WHERE p.parent_thread_id=q.thread_id
       AND (p.finished=0 OR p.deliver_after>=0))
     OR EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later
       WHERE later.thread_id=q.thread_id AND later.ordinal>r.ordinal
       AND later.status IN ('starting','preparing','queued','running','waiting'))
   ) AS waiting
   FROM orchestration_v2_pending_thread_closes q
   JOIN projection_threads t ON t.thread_id=q.thread_id AND t.archived_at IS NULL AND t.deleted_at IS NULL
   JOIN orchestration_v2_projection_runs r ON r.run_id=q.run_id AND r.thread_id=q.thread_id
   JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=q.attempt_id AND a.run_id=q.run_id
   WHERE q.thread_id=${request.threadId} AND q.command_id=${request.commandId}
     AND q.action=${request.action} AND q.expires_at>${now}
     AND a.attempt_ordinal=(SELECT MAX(attempt_ordinal) FROM orchestration_v2_projection_run_attempts WHERE run_id=q.run_id)
     AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later
       WHERE later.thread_id=q.thread_id AND later.ordinal>r.ordinal
       AND (later.status IN ('failed','interrupted','rolled_back')
         OR (later.status='cancelled' AND EXISTS(SELECT 1 FROM orchestration_v2_projection_run_attempts
           WHERE run_id=later.run_id))))
     AND NOT EXISTS(SELECT 1 FROM orchestration_events e WHERE e.aggregate_kind='thread'
       AND e.stream_id=q.thread_id AND e.sequence>q.requested_sequence AND (
         e.event_type IN ('thread.deleted','thread.archived','thread.created','thread.reverted',
          'thread.settled','thread.pinned','thread.snoozed','thread.session-stop-requested',
          'thread.runtime-mode-set','thread.interaction-mode-set')
         OR (e.event_type IN ('thread.unsettled','thread.unsnoozed') AND json_extract(e.payload_json,'$.reason')='user')
         OR (e.event_type='thread.turn-interrupt-requested' AND json_extract(e.payload_json,'$.queuedMessageId') IS NULL)
         OR (e.event_type='thread.message-sent' AND json_extract(e.payload_json,'$.role')='user'
           AND json_extract(e.metadata_json,'$.delegatedCompletion') IS NULL)
         OR (e.event_type='thread.meta-updated' AND
            (json_extract(e.payload_json,'$.workspaceMove') IS NOT NULL OR json_extract(e.payload_json,'$.providerSwitch') IS NOT NULL))
       ))`;
  if (!row || (row.status !== "completed" && row.status !== "running")) return "cancel" as const;
  return row.status === "running" || row.waiting ? ("wait" as const) : ("ready" as const);
});
