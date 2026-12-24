import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// A lost callback can be answered only as a new message in its original run.
// Keep partial replies until all the questions for this turn have answers.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_recovered_questions (
   thread_id TEXT NOT NULL, request_id TEXT NOT NULL, run_id TEXT NOT NULL,
   activity_id TEXT NOT NULL, answer_text TEXT,
   PRIMARY KEY(thread_id,request_id)
 )`;
  yield* sql`CREATE INDEX idx_input_activity_request ON projection_thread_activities(
       thread_id, json_extract(payload_json,'$.requestId'),created_at DESC,activity_id DESC)
       WHERE kind IN ('user-input.requested','user-input.resolved')`;
  yield* sql`CREATE INDEX idx_input_activity_turn ON projection_thread_activities(thread_id,turn_id)
       WHERE kind='user-input.requested'`;
  yield* sql`DROP VIEW orchestration_v2_live_task_questions`;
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
    WHERE r.status='running' AND ((attempt.status='running'
      AND s.status='running' AND s.active_turn_id=attempt.provider_turn_id
      AND s.provider_instance_id=attempt.provider_instance_id
      AND (a.turn_id IS NULL OR a.turn_id=s.active_turn_id))
        OR (attempt.status='interrupted' AND s.provider_instance_id=attempt.provider_instance_id AND EXISTS (
          SELECT 1 FROM orchestration_v2_recovered_questions x WHERE x.thread_id=c.thread_id
          AND x.run_id=r.run_id AND x.activity_id=q.activity_id AND x.request_id=q.request_id
          AND x.answer_text IS NULL)))
      AND a.kind='user-input.requested' AND c.pending_user_input_count>0
      AND c.deleted_at IS NULL AND c.archived_at IS NULL AND p.deleted_at IS NULL AND p.archived_at IS NULL`;
  yield* sql`DROP VIEW peer_live_received_questions`;
  yield* sql`CREATE VIEW peer_live_received_questions AS
    SELECT q.*,i.client_id,i.task_id,i.thread_id,a.payload_json
    FROM peer_received_questions q
    JOIN peer_received_tasks i ON i.run_id=q.run_id AND i.live_owner_task IS NULL AND i.detached=0
    JOIN orchestration_v2_projection_runs r ON r.run_id=i.run_id AND r.thread_id=i.thread_id
    JOIN orchestration_v2_projection_run_attempts b ON b.run_id=r.run_id AND b.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    JOIN projection_thread_sessions s ON s.thread_id=i.thread_id AND s.provider_instance_id=b.provider_instance_id
    JOIN projection_threads t ON t.thread_id=i.thread_id AND t.deleted_at IS NULL AND t.archived_at IS NULL
    JOIN projection_thread_activities a ON a.activity_id=q.activity_id AND a.thread_id=i.thread_id
    JOIN peer_task_grants g ON g.client_id=i.client_id AND g.project_id=t.project_id
    JOIN peer_clients c ON c.id=g.client_id
    JOIN projection_projects p ON p.project_id=t.project_id AND p.workspace_root=g.workspace_root AND p.created_at=g.project_created_at
    WHERE r.status='running' AND t.pending_user_input_count>0 AND a.kind='user-input.requested'
    AND ((b.status='running' AND s.status='running' AND s.active_turn_id=b.provider_turn_id
      AND (a.turn_id IS NULL OR a.turn_id=s.active_turn_id))
      OR (b.status='interrupted' AND EXISTS (
        SELECT 1 FROM orchestration_v2_recovered_questions x WHERE x.thread_id=i.thread_id
        AND x.run_id=r.run_id AND x.activity_id=q.activity_id AND x.request_id=q.request_id
        AND x.answer_text IS NULL)))
    AND p.deleted_at IS NULL AND c.access<>'read-only' AND c.expires_at>unixepoch('subsec')*1000
    AND NOT EXISTS(SELECT 1 FROM peer_task_stops x WHERE x.client_id=i.client_id AND x.task_id=i.task_id)`;
  yield* sql`CREATE TRIGGER close_recovered_questions AFTER UPDATE OF status ON orchestration_v2_projection_runs
     WHEN OLD.status='running' AND NEW.status!='running'
     BEGIN DELETE FROM orchestration_v2_recovered_questions WHERE thread_id=NEW.thread_id AND run_id=NEW.run_id; END`;
});
