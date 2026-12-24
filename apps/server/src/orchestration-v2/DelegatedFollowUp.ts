import type {
  DelegatedTaskOrigin,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnId,
} from "@notcodex/contracts";
import { canSteerMessage } from "@notcodex/shared/waitingRuns";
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
    provider: string;
  }>`SELECT r.provider, r.run_id AS runId, a.provider_turn_id AS turnId,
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

type Instruction = {
  readonly threadId: ThreadId;
  readonly mode?: "auto" | "queue" | "steer" | "restart" | undefined;
  readonly freshContext?: boolean;
  readonly message: string;
};

type Delivery = "started" | "queued" | "steered" | "restarted";

// Read the newest owner and the active attempt in one snapshot. A queued
// instruction may be newer than the live turn. Never fall back to a queue
// when a running turn exists but the caller cannot control it.
export function planFollowUp<
  S extends { busy: number; provider: string; turnId: TurnId | null },
  E,
>(
  sql: SqlClient.SqlClient,
  input: Instruction,
  read: (running: boolean) => Effect.Effect<S | undefined, E>,
) {
  return sql.withTransaction(
    Effect.gen(function* () {
      const origin = yield* read(false);
      if (!origin) return;
      let delivery: Delivery = origin.busy ? "queued" : "started";
      let active: S | undefined;
      if (!input.freshContext && input.mode !== "queue") {
        if (input.mode === "restart") {
          delivery = "restarted";
          active = yield* read(true);
        } else if (origin.busy && canSteerMessage(origin.provider, input.message)) {
          active = yield* read(true);
          if (active?.turnId) delivery = "steered";
          else {
            const [running] = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs r
            JOIN orchestration_v2_projection_run_attempts a
              ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
              AND a.run_id=r.run_id AND a.status='running'
            WHERE r.thread_id=${input.threadId} AND r.status='running'
              AND a.provider_turn_id IS NOT NULL LIMIT 1`;
            if (running) return;
            active = undefined;
          }
        }
      }
      return { origin, active, delivery };
    }),
  );
}

export function followUpDispatch(delivery: Delivery, runId: RunId) {
  switch (delivery) {
    case "steered":
      return { type: "steer_active", targetRunId: runId } as const;
    case "restarted":
      return { type: "restart_active", targetRunId: runId } as const;
    case "queued":
      return { type: "queue_after_active" } as const;
    case "started":
      return { type: "start_immediately" } as const;
  }
}

// A send can wait in the engine queue while the child finishes. Only a
// normal completion of the exact original turn permits starting new work.
// The engine still verifies ownership, unread notices and permissions.
export const finishedSteerTarget = Effect.fn("DelegatedFollowUp.finishedSteerTarget")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: RunId,
  turn: TurnId,
) {
  const [row] = yield* sql`SELECT 1 FROM orchestration_v2_projection_runs r
    JOIN orchestration_events e ON e.event_id=r.run_id
    JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.thread_id=r.thread_id
    WHERE r.run_id=${runId} AND r.thread_id=${threadId} AND r.status='completed'
      AND a.provider_turn_id=${turn}
      AND a.attempt_ordinal=(SELECT MAX(attempt_ordinal) FROM orchestration_v2_projection_run_attempts WHERE run_id=r.run_id)
      AND NOT EXISTS(SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread'
        AND stop.stream_id=r.thread_id AND stop.sequence>e.sequence
        AND (stop.event_type='thread.session-stop-requested' OR (stop.event_type='thread.turn-interrupt-requested'
          AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL)))`;
  return !!row;
});
