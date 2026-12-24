import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The receiving server owns the provider request. Only the original run
  // may answer it, even when another turn reuses a provider request ID.
  yield* sql`CREATE TABLE peer_received_questions(
    question_id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL, request_id TEXT NOT NULL,
    activity_id TEXT NOT NULL, answer_event_id TEXT, UNIQUE(run_id,request_id))`;
  yield* sql`CREATE TRIGGER clear_received_questions AFTER UPDATE OF status ON orchestration_v2_projection_runs
    WHEN OLD.status IN ('starting','running') AND NEW.status NOT IN ('starting','running')
    BEGIN DELETE FROM peer_received_questions WHERE run_id=NEW.run_id; END`;
  yield* sql`CREATE VIEW peer_live_received_questions AS
    SELECT q.*,i.client_id,i.task_id,i.thread_id,a.payload_json
    FROM peer_received_questions q
    JOIN peer_received_tasks i ON i.run_id=q.run_id AND i.live_owner_task IS NULL AND i.detached=0
    JOIN orchestration_v2_projection_runs r ON r.run_id=i.run_id AND r.thread_id=i.thread_id
    JOIN orchestration_v2_projection_run_attempts b ON b.run_id=r.run_id AND b.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    JOIN projection_thread_sessions s ON s.thread_id=i.thread_id AND s.active_turn_id=b.provider_turn_id AND s.provider_instance_id=b.provider_instance_id
    JOIN projection_threads t ON t.thread_id=i.thread_id AND t.deleted_at IS NULL AND t.archived_at IS NULL
    JOIN projection_thread_activities a ON a.activity_id=q.activity_id AND a.thread_id=i.thread_id
    JOIN peer_task_grants g ON g.client_id=i.client_id AND g.project_id=t.project_id
    JOIN peer_clients c ON c.id=g.client_id
    JOIN projection_projects p ON p.project_id=t.project_id AND p.workspace_root=g.workspace_root AND p.created_at=g.project_created_at
    WHERE r.status='running' AND b.status='running' AND s.status='running' AND t.pending_user_input_count>0
    AND (a.turn_id IS NULL OR a.turn_id=s.active_turn_id) AND a.kind='user-input.requested'
    AND p.deleted_at IS NULL AND c.access<>'read-only' AND c.expires_at>unixepoch('subsec')*1000
    AND NOT EXISTS(SELECT 1 FROM peer_task_stops x WHERE x.client_id=i.client_id AND x.task_id=i.task_id)`;
  // A remote identifier is untrusted and can collide with a local question.
  // Use a local handle in provider prompts and persist only the mapping.
  yield* sql`CREATE TABLE peer_outgoing_questions(
    question_id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL REFERENCES peer_outgoing_tasks(task_id) ON DELETE CASCADE,
    remote_id TEXT NOT NULL, delivery TEXT NOT NULL DEFAULT 'pending' CHECK(delivery IN ('pending','wait','sent')),
    UNIQUE(task_id,remote_id))`;
  yield* sql`CREATE VIEW peer_live_outgoing_questions AS
    SELECT q.*,n.environment_id,n.secret_name,n.parent_thread_id,n.parent_run_id,n.provider_instance_id,
      json_extract(n.result_json,'$.childThreadId') AS child_thread_id,n.deliver_after,
      (q.delivery='pending' OR (q.delivery='wait' AND parent.status='completed')) AS can_notify
    FROM peer_outgoing_questions q
    JOIN peer_outgoing_tasks n ON n.task_id=q.task_id
    JOIN peer_links l ON l.secret_name=n.secret_name AND l.environment_id=n.environment_id
    JOIN orchestration_v2_projection_runs parent ON parent.run_id=n.parent_run_id AND parent.thread_id=n.parent_thread_id
    WHERE n.finished=0 AND n.cancel_requested=0 AND n.detached=0 AND n.failures=0 AND n.deliver_after>=0
      AND l.access<>'read-only' AND l.expires_at>unixepoch('subsec')*1000`;
  yield* sql`CREATE TRIGGER clear_linked_questions AFTER UPDATE OF finished,cancel_requested,detached ON peer_outgoing_tasks
    WHEN NEW.finished=1 OR NEW.cancel_requested=1 OR NEW.detached=1
    BEGIN DELETE FROM peer_outgoing_questions WHERE task_id=NEW.task_id; END`;
});
