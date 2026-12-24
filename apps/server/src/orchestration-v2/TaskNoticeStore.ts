import type { OrchestrationEvent, ThreadId, ProviderInstanceId, RunId } from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { makeDelegatedQuestions } from "./DelegatedQuestions.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

// A held send needs a user to resume the queue. An ordinary queued send
// must not inherit the current provider turn's question or approval.
export const taskNeedsInput = (sql: SqlClient.SqlClient) => sql`(
  (r.status='running' AND (t.pending_approval_count>0 OR t.pending_user_input_count>0))
  OR (r.status='queued' AND coalesce(json_extract(r.payload_json,'$.queueHeld'),0)=1))`;

// Both tool results and parent notifications refer to the original attempt.
// A human can keep using the child after the delegated run ends.
export const taskReport = (
  sql: SqlClient.SqlClient,
  limit = 16000,
) => sql`CASE WHEN r.status IN ('completed','failed') THEN (
       SELECT substr(m.text,1,${limit}) FROM projection_thread_messages m
       WHERE m.thread_id=r.thread_id AND m.turn_id=a.provider_turn_id
         AND m.role='assistant' AND m.is_streaming=0 ORDER BY m.created_at DESC,m.message_id DESC LIMIT 1
     ) END`;

export const makeTaskNoticeStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const questions = yield* makeDelegatedQuestions;
  const record = Effect.fn("TaskNoticeStore.record")(function* (event: OrchestrationEvent) {
    if (event.type === "thread.message-sent" && event.payload.editedQueuedRunId) {
      const id = event.payload.editedQueuedRunId;
      // Later queued turns can inherit the user's edited text.
      yield* sql`UPDATE peer_received_tasks SET detached=1 WHERE thread_id=${event.payload.threadId}
      AND run_id IN (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${event.payload.threadId} AND status='queued')`;
      yield* sql`INSERT OR IGNORE INTO orchestration_v2_detached_task_runs(run_id)
       SELECT event_id FROM orchestration_events WHERE event_id=${id} AND stream_id=${event.payload.threadId}
       AND event_type='thread.turn-start-requested' AND json_extract(metadata_json,'$.delegatedTask') IS NOT NULL`;
      yield* sql`DELETE FROM orchestration_v2_pending_task_notices WHERE run_id=${id}`;
    }
    if (
      event.type === "thread.message-sent" &&
      event.payload.promotedRunId &&
      event.payload.steerTargetRunId
    ) {
      const { threadId, promotedRunId, steerTargetRunId, messageId } = event.payload;
      // Send now can only share the result of another run on this same link.
      yield* sql`UPDATE peer_received_tasks AS queued SET
        live_owner_task=active.task_id,run_id=active.run_id,delivery='steered',receipt_event_id=${event.eventId}
        FROM peer_received_tasks AS active
        WHERE queued.thread_id=${threadId} AND queued.run_id=${promotedRunId} AND queued.message_id=${messageId}
        AND queued.detached=0 AND active.thread_id=queued.thread_id AND active.client_id=queued.client_id
        AND active.run_id=${steerTargetRunId} AND active.live_owner_task IS NULL AND active.detached=0`;
      yield* sql`UPDATE peer_received_tasks SET detached=1 WHERE thread_id=${threadId} AND run_id=${promotedRunId}`;
    }
    if (
      event.type === "thread.message-sent" &&
      (event.payload.steerTargetRunId || event.payload.restart)
    ) {
      const { threadId, messageId } = event.payload;
      const target = event.payload.steerTargetRunId ?? event.payload.restart!.targetRunId;
      // An instruction from outside the link changes the active answer and
      // the context inherited by pending turns. Leave those turns local.
      yield* sql`UPDATE peer_received_tasks SET detached=1 WHERE thread_id=${threadId}
      AND (run_id=${target} OR run_id IN (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId} AND status='queued'))
      AND NOT EXISTS (SELECT 1 FROM peer_received_tasks own WHERE own.thread_id=${threadId} AND own.message_id=${messageId}
       AND own.run_id=${target} AND own.detached=0)`;
    }
    yield* questions.record(event);
    if (
      event.type === "thread.turn-start-requested" &&
      event.metadata.delegatedTask?.notifyAfter !== undefined
    ) {
      const origin = event.metadata.delegatedTask;
      yield* sql`INSERT INTO orchestration_v2_pending_task_notices
       (task_id, parent_thread_id, parent_run_id, provider_instance_id, child_thread_id, run_id, deliver_after)
       VALUES (${event.commandId},${origin.parentThreadId},${origin.parentRunId},${origin.providerInstanceId},
       ${event.payload.threadId},${event.eventId},${origin.notifyAfter})`;
    }
    if (
      event.type === "thread.message-sent" &&
      event.metadata.delegatedCompletion &&
      !event.metadata.delegatedCompletion.questionIds
    ) {
      const notice = event.metadata.delegatedCompletion;
      // Claim the entire batch in the same transaction as the wake. A read,
      // Stop or competing delivery can win while the command is in the queue.
      const claimed = yield* sql`DELETE FROM orchestration_v2_pending_task_notices
       WHERE deliver_after<=${yield* Clock.currentTimeMillis} AND parent_thread_id=${event.payload.threadId} AND parent_run_id=${notice.parentRunId}
       AND provider_instance_id=${notice.providerInstanceId} AND task_id IN ${sql.in(notice.taskIds)}
       AND run_id IN (SELECT run_id FROM orchestration_v2_projection_runs
         WHERE run_id=orchestration_v2_pending_task_notices.run_id
         AND status IN ('completed','failed','cancelled','interrupted'))
       RETURNING task_id`;
      const remote = yield* sql`UPDATE peer_outgoing_tasks SET deliver_after=-1
      WHERE finished=1 AND deliver_after BETWEEN 0 AND ${yield* Clock.currentTimeMillis}
      AND parent_thread_id=${event.payload.threadId} AND parent_run_id=${notice.parentRunId}
      AND provider_instance_id=${notice.providerInstanceId} AND task_id IN ${sql.in(notice.taskIds)}
      RETURNING task_id`;
      if (claimed.length + remote.length !== notice.taskIds.length)
        return yield* new OrchestrationCommandInvariantError({
          commandType: "message.dispatch",
          detail: "The task result was read, cancelled or changed before delivery.",
        });
    }
    const stopRemote = (
      id: ThreadId,
      detach = false,
    ) => sql`UPDATE peer_outgoing_tasks SET deliver_after=-1,cancel_requested=1,detached=max(detached,${Number(detach)}),
      next_check=0
      WHERE parent_thread_id=${id} AND (${Number(detach)} OR finished=0 OR deliver_after>=0)`;
    if (
      event.type === "thread.deleted" ||
      event.type === "thread.reverted" ||
      (event.type === "thread.meta-updated" && event.payload.workspaceMove)
    ) {
      yield* stopRemote(event.payload.threadId, true);
      yield* sql`DELETE FROM orchestration_v2_pending_task_notices
       WHERE parent_thread_id=${event.payload.threadId} OR child_thread_id=${event.payload.threadId}`;
    } else if (
      event.type === "thread.archived" ||
      event.type === "thread.runtime-mode-set" ||
      event.type === "thread.interaction-mode-set" ||
      event.type === "thread.settled" ||
      event.type === "thread.session-stop-requested" ||
      (event.type === "thread.meta-updated" &&
        (event.payload.providerSwitch ||
          event.payload.worktreePath !== undefined ||
          event.payload.branch !== undefined)) ||
      (event.type === "thread.turn-interrupt-requested" &&
        event.payload.queuedMessageId === undefined)
    ) {
      yield* stopRemote(event.payload.threadId);
      yield* sql`DELETE FROM orchestration_v2_pending_task_notices WHERE parent_thread_id=${event.payload.threadId}`;
    }
  });
  const parentReady = sql`parent.status IN ('running','completed')
      AND p.deleted_at IS NULL AND p.archived_at IS NULL
      AND p.pending_approval_count=0 AND p.pending_user_input_count=0
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_pending_merge_backs WHERE thread_id=p.thread_id)
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_pending_context_handoffs WHERE thread_id=p.thread_id)
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs q
        WHERE q.thread_id=p.thread_id AND q.status IN ('queued','preparing','starting','waiting'))`;
  // Start each branch with pending work. Otherwise SQLite can check every
  // visible thread and its runs even when there are no results to deliver.
  const ready = (now: number) => sql<{
    taskId: string;
    parentId: ThreadId;
    parentRunId: RunId;
    instanceId: ProviderInstanceId;
    childId: ThreadId;
    parentStatus: string;
    status: string;
    report: string | null;
    latest: number;
  }>`SELECT n.task_id AS taskId,n.parent_thread_id AS parentId,n.parent_run_id AS parentRunId,
    n.provider_instance_id AS instanceId,n.child_thread_id AS childId,r.status,parent.status AS parentStatus,
    ${taskReport(sql)} AS report,
    NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later
       WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal) AS latest,n.rowid AS ordinal
    FROM orchestration_v2_pending_task_notices n
    CROSS JOIN orchestration_v2_projection_runs r ON r.run_id=n.run_id AND r.thread_id=n.child_thread_id
    CROSS JOIN orchestration_v2_projection_runs parent ON parent.run_id=n.parent_run_id AND parent.thread_id=n.parent_thread_id
    CROSS JOIN projection_threads p ON p.thread_id=n.parent_thread_id
    CROSS JOIN projection_threads c ON c.thread_id=n.child_thread_id AND c.project_id=p.project_id
    LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
       AND a.attempt_ordinal=(SELECT MAX(attempt_ordinal) FROM orchestration_v2_projection_run_attempts WHERE run_id=r.run_id)
    WHERE n.deliver_after<=${now} AND (r.status IN ('completed','failed','interrupted','cancelled')
      OR (r.status='running' AND c.pending_user_input_count>0 AND EXISTS
       (SELECT 1 FROM orchestration_v2_task_questions q WHERE q.task_id=n.task_id AND q.answer_event_id IS NULL
        AND (q.delivery='pending' OR (q.delivery='wait' AND parent.status='completed')))))
      AND c.deleted_at IS NULL AND ${parentReady}
    UNION ALL
    SELECT n.task_id,n.parent_thread_id,n.parent_run_id,n.provider_instance_id,
     coalesce(json_extract(n.result_json,'$.childThreadId'),n.task_id),
     json_extract(n.result_json,'$.status'),parent.status,json_extract(n.result_json,'$.summary'),0,n.rowid
    FROM peer_outgoing_tasks n INDEXED BY peer_notices
    CROSS JOIN orchestration_v2_projection_runs parent ON parent.run_id=n.parent_run_id AND parent.thread_id=n.parent_thread_id
    CROSS JOIN projection_threads p ON p.thread_id=n.parent_thread_id
    WHERE n.finished=1 AND n.deliver_after BETWEEN 0 AND ${now}
      AND ${parentReady}
    UNION ALL
    SELECT n.task_id,n.parent_thread_id,n.parent_run_id,n.provider_instance_id,
      n.child_thread_id,'running',parent.status,NULL,0,0
    FROM peer_live_outgoing_questions n
    CROSS JOIN orchestration_v2_projection_runs parent ON parent.run_id=n.parent_run_id
    CROSS JOIN projection_threads p ON p.thread_id=n.parent_thread_id
    WHERE n.can_notify AND n.deliver_after<=${now} AND ${parentReady}
    GROUP BY n.task_id
    ORDER BY parentId,parentRunId,ordinal`;
  return { record, ready, questions };
});
