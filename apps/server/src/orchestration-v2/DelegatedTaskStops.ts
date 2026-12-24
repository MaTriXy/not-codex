import { launchRunId } from "./WakeOrigins.ts";
import { stillDelegated, parentStopped } from "./DelegatedFollowUp.ts";
import { CommandId, type OrchestrationEvent, type RunId, type ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";

type StopScope = { parent?: ThreadId; child?: ThreadId };

// Drive the join from the partial index even when a parent owns thousands
// of finished tasks. Only open runs need ownership and stop-event checks.
export const delegatedStopCandidates = (sql: SqlClient.SqlClient, scope: StopScope) =>
  sql<{
    parent: ThreadId;
    threadId: ThreadId;
    runId: RunId;
    taskId: string;
    status: string;
  }>`SELECT
        json_extract(e.metadata_json,'$.delegatedTask.parentThreadId') AS parent,
        r.thread_id AS threadId, r.run_id AS runId, r.status,
        CASE WHEN r.run_id=e.event_id THEN e.command_id ELSE 'wake:'||r.run_id END AS taskId
      FROM orchestration_v2_projection_runs r INDEXED BY idx_stoppable_runs
      CROSS JOIN orchestration_events e ON r.thread_id=e.stream_id
        AND e.event_id=${launchRunId(sql)}
      LEFT JOIN projection_thread_sessions s ON s.thread_id=e.stream_id
      WHERE r.status IN ('preparing','queued','running')
        AND e.event_type='thread.turn-start-requested' AND json_valid(e.metadata_json)
        AND e.command_id GLOB 'delegate-*' AND ${stillDelegated(sql)}
        ${scope.parent ? sql`AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${scope.parent}` : sql``}
        ${scope.child ? sql`AND e.aggregate_kind='thread' AND r.thread_id=${scope.child}` : sql``}
        AND (r.status!='running' OR s.active_turn_id IS NOT NULL OR EXISTS(
        SELECT 1 FROM orchestration_v2_recovered_questions q WHERE q.thread_id=r.thread_id AND q.run_id=r.run_id))
        AND ${parentStopped(sql)}
        AND NOT EXISTS (SELECT 1 FROM orchestration_events stopped WHERE stopped.aggregate_kind='thread'
          AND stopped.stream_id=e.stream_id AND stopped.sequence>e.sequence
          AND stopped.event_type='thread.turn-interrupt-requested'
          AND json_extract(stopped.payload_json,'$.runId')=r.run_id)`;

// The parent Stop is the durable request. Match only tasks accepted before it.
// Replay before pending launches and check again at provider turn attachment:
// a starting attempt has neither a cancellable preparation nor a turn ID.
export const makeDelegatedTaskStops = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const reconcile = Effect.fn("DelegatedTasks.reconcileStops")(
    function* (scope: StopScope) {
      const rows = yield* delegatedStopCandidates(sql, scope);
      for (const row of rows) {
        const commandId = CommandId.make("server:stop-child:" + row.taskId + ":" + row.status);
        const command = { threadId: row.threadId, runId: row.runId, commandId };
        yield* engine
          .dispatch(
            row.status === "queued"
              ? { ...command, type: "queued-run.cancel" }
              : { ...command, type: "run.interrupt", reason: "Parent thread stopped" },
            row.status === "queued" ? { parentTaskStop: row.parent } : undefined,
          )
          .pipe(
            Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void),
            Effect.catch((error) =>
              Effect.logWarning("Could not stop a delegated task", { error, runId: row.runId }),
            ),
          );
      }
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not reconcile delegated task stops", { error }),
    ),
  );
  // The provider may publish its session before or after sendTurn resolves.
  // Both paths recheck the committed run ID. They share one cancellation receipt.
  const onTurn = (threadId: ThreadId) =>
    threadId.startsWith("task-") ? reconcile({ child: threadId }) : Effect.void;
  const onEvent = (event: OrchestrationEvent) => {
    if (
      event.type === "thread.session-stop-requested" ||
      event.type === "thread.deleted" ||
      (event.type === "thread.turn-interrupt-requested" &&
        event.payload.queuedMessageId === undefined)
    )
      return reconcile({ parent: event.payload.threadId });
    if (event.type === "thread.session-set" && event.payload.session.activeTurnId)
      return onTurn(event.payload.threadId);
    return Effect.void;
  };
  return { recover: reconcile({}), onEvent, onTurn };
});
