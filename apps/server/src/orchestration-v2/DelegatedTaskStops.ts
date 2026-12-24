import { CommandId, type OrchestrationEvent, type RunId, type ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";

// The parent Stop is the durable request. Match only tasks accepted before it.
// Replay before pending launches and check again at provider turn attachment:
// a starting attempt has neither a cancellable preparation nor a turn ID.
export const makeDelegatedTaskStops = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const reconcile = Effect.fn("DelegatedTasks.reconcileStops")(
    function* (scope: { parent?: ThreadId; child?: ThreadId }) {
      const rows = yield* sql<{
        threadId: ThreadId;
        runId: RunId;
        taskId: string;
        status: string;
      }>`SELECT
        e.stream_id AS threadId, e.event_id AS runId, e.command_id AS taskId, r.status
      FROM orchestration_events e
      JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id AND r.thread_id=e.stream_id
      LEFT JOIN projection_thread_sessions s ON s.thread_id=e.stream_id
      WHERE e.event_type='thread.turn-start-requested' AND json_valid(e.metadata_json)
        AND e.command_id GLOB 'delegate-*'
        ${scope.parent ? sql`AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${scope.parent}` : sql``}
        ${scope.child ? sql`AND e.aggregate_kind='thread' AND e.stream_id=${scope.child}` : sql``}
        AND (r.status IN ('preparing','queued') OR (r.status='running' AND s.active_turn_id IS NOT NULL))
        AND EXISTS (SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread'
          AND stop.stream_id=json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')
          AND stop.sequence>e.sequence
          AND (stop.event_type IN ('thread.session-stop-requested','thread.deleted')
            OR (stop.event_type='thread.turn-interrupt-requested' AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL)))
        AND NOT EXISTS (SELECT 1 FROM orchestration_events stopped WHERE stopped.aggregate_kind='thread'
          AND stopped.stream_id=e.stream_id AND stopped.sequence>e.sequence
          AND stopped.event_type='thread.turn-interrupt-requested'
          AND json_extract(stopped.payload_json,'$.runId')=r.run_id)`;
      for (const row of rows) {
        const commandId = CommandId.make("server:stop-child:" + row.taskId + ":" + row.status);
        const command = { threadId: row.threadId, runId: row.runId, commandId };
        yield* engine
          .dispatch(
            row.status === "queued"
              ? { ...command, type: "queued-run.cancel" }
              : { ...command, type: "run.interrupt", reason: "Parent thread stopped" },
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
