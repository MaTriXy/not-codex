import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Only the current question stays addressable. The provider may reuse a
// request ID, so the parent addresses the immutable event that opened it.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_task_questions (
   question_id TEXT PRIMARY KEY NOT NULL,
   task_id TEXT NOT NULL REFERENCES orchestration_v2_pending_task_notices(task_id) ON DELETE CASCADE,
   request_id TEXT NOT NULL,
   activity_id TEXT NOT NULL,
   delivery TEXT NOT NULL DEFAULT 'pending' CHECK(delivery IN ('pending','wait','sent')),
   answer_event_id TEXT,
   UNIQUE(task_id,request_id)
 )`;
  yield* sql`CREATE VIEW orchestration_v2_live_task_questions AS
    SELECT q.*, n.parent_thread_id,n.parent_run_id,n.provider_instance_id,n.child_thread_id,
      n.deliver_after, a.payload_json,
      (q.delivery='pending' OR (q.delivery='wait' AND parent.status='completed')) AS can_notify
    FROM orchestration_v2_task_questions q
    JOIN orchestration_v2_pending_task_notices n ON n.task_id=q.task_id
    JOIN orchestration_v2_projection_runs r ON r.run_id=n.run_id AND r.thread_id=n.child_thread_id
    JOIN orchestration_v2_projection_runs parent ON parent.run_id=n.parent_run_id
    JOIN orchestration_v2_projection_run_attempts attempt ON attempt.run_id=r.run_id
      AND attempt.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    JOIN projection_thread_sessions s ON s.thread_id=n.child_thread_id
    JOIN projection_threads c ON c.thread_id=n.child_thread_id
    JOIN projection_threads p ON p.thread_id=n.parent_thread_id AND p.project_id=c.project_id
    JOIN projection_thread_activities a ON a.activity_id=q.activity_id AND a.thread_id=c.thread_id
    WHERE r.status='running' AND attempt.status='running'
      AND s.status='running' AND s.active_turn_id=attempt.provider_turn_id
      AND s.provider_instance_id=attempt.provider_instance_id
      AND (a.turn_id IS NULL OR a.turn_id=s.active_turn_id)
      AND a.kind='user-input.requested' AND c.pending_user_input_count>0
      AND c.deleted_at IS NULL AND c.archived_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`;
});
