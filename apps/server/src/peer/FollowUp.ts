import type {
  ProviderInstanceId,
  ThreadId,
  TurnId,
  RunId,
  RuntimeMode,
  MessageId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { PeerSend } from "./TaskProtocol.ts";

export type FollowUp = {
  readonly previousRunId: RunId;
  readonly messageId: MessageId;
  readonly senderMode: RuntimeMode;
  readonly delivery: "started" | "queued" | "restarted" | "steered";
  readonly live?: { runId: RunId; turnId: TurnId; taskId: string };
};

// Check ownership after selecting the latest run. A later user turn must
// never allow the link to resume a conversation with private context.
export const peerSource = Effect.fn("PeerFollowUp.source")(function* (
  sql: SqlClient.SqlClient,
  clientId: string,
  threadId: ThreadId,
  sourceTaskId: string,
  running = false,
) {
  const [row] = yield* sql<{
    taskId: string;
    runId: RunId;
    turnId: TurnId | null;
    instance: ProviderInstanceId;
    busy: number;
  }>`
 SELECT i.task_id AS taskId,r.run_id AS runId,a.provider_turn_id AS turnId,r.provider_instance_id AS instance,
 EXISTS(SELECT 1 FROM orchestration_v2_projection_runs work WHERE work.thread_id=r.thread_id
 AND work.status IN ('preparing','starting','running','queued')) AS busy
 FROM orchestration_v2_projection_runs r
 JOIN peer_received_tasks i ON i.run_id=r.run_id AND i.live_owner_task IS NULL AND i.thread_id=r.thread_id
 JOIN peer_received_tasks origin ON origin.client_id=i.client_id AND origin.thread_id=i.thread_id AND origin.task_id=${sourceTaskId}
 JOIN orchestration_events e ON e.event_id=r.run_id
 LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
 AND a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId') AND a.status='running'
 WHERE i.client_id=${clientId} AND i.detached=0 AND origin.detached=0
 AND NOT EXISTS(SELECT 1 FROM peer_received_tasks edited WHERE edited.thread_id=r.thread_id AND edited.detached=1)
 AND NOT EXISTS(SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread'
 AND stop.stream_id=r.thread_id AND stop.sequence>e.sequence AND r.status IN ('running','preparing','starting')
 AND (stop.event_type='thread.session-stop-requested' OR
 (stop.event_type='thread.turn-interrupt-requested' AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL
 AND COALESCE(json_extract(stop.payload_json,'$.runId'),r.run_id)=r.run_id)))
 AND r.run_id=(SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}
 ${running ? sql`AND status='running'` : sql``} ORDER BY ordinal DESC LIMIT 1)
 AND r.status NOT IN ('rolled_back','waiting')
 AND NOT EXISTS(SELECT 1 FROM orchestration_events later WHERE later.aggregate_kind='thread' AND later.stream_id=r.thread_id AND later.sequence>e.sequence
 AND (later.event_type IN ('thread.deleted','thread.created','thread.reverted')
 OR (later.event_type='thread.meta-updated' AND (json_extract(later.payload_json,'$.workspaceMove') IS NOT NULL OR json_extract(later.payload_json,'$.providerSwitch') IS NOT NULL))))
 AND NOT EXISTS(SELECT 1 FROM peer_task_stops s WHERE s.client_id=i.client_id AND s.task_id=i.task_id AND r.status IN ('preparing','starting','running','queued'))`;
  return row;
});

export function liveFollowUp(input: Pick<PeerSend, "mode" | "freshContext">, busy: boolean) {
  return (
    !input.freshContext &&
    input.mode !== "queue" &&
    (busy || input.mode === "steer" || input.mode === "restart")
  );
}
