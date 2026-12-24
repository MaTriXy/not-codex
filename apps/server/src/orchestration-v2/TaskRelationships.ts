import {
  OrchestrationGetSnapshotError,
  type TaskRelationship,
  type BackgroundTaskWait,
  type ThreadId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { stillDelegated } from "./DelegatedFollowUp.ts";
import { taskNeedsInput } from "./TaskNoticeStore.ts";

// Use launch records, not thread titles or the latest session. A person may
// have started independent work in the same thread since the task finished.
// Keep payloads, prompts and link credentials out of navigation updates.
export const readTaskRelationships = (
  sql: SqlClient.SqlClient,
  wait: (id: ThreadId) => BackgroundTaskWait | null,
) =>
  sql<TaskRelationship & { checkBackground: number }>`
  WITH edges AS (
    SELECT p.thread_id AS parent, NULL AS environment, t.thread_id AS child,
      CASE WHEN ${taskNeedsInput(sql)} THEN 2
           WHEN r.status IN ('preparing','starting','running','waiting','queued') THEN 1 ELSE 0 END AS priority,
      r.status='completed' AND NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later
        WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal) AS latest
    FROM orchestration_events e INDEXED BY idx_delegated_tasks_parent
    JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id AND r.thread_id=e.stream_id
    JOIN orchestration_v2_projection_runs owner ON owner.run_id=json_extract(e.metadata_json,'$.delegatedTask.parentRunId')
      AND owner.thread_id=json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')
    JOIN projection_threads t ON t.thread_id=e.stream_id
    JOIN projection_threads p ON p.thread_id=owner.thread_id
      AND p.project_id=t.project_id
    WHERE e.event_type='thread.turn-start-requested' AND json_valid(e.metadata_json)
      AND e.command_id GLOB 'delegate-*' AND ${stillDelegated(sql)}
      AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.archived_at IS NULL AND p.archived_at IS NULL
      AND owner.status!='rolled_back' AND r.status!='rolled_back'
    UNION ALL
    SELECT n.parent_thread_id,n.environment_id,n.child_thread_id,
      CASE WHEN n.finished OR n.failures>0 OR n.cancel_requested THEN 0
           WHEN json_extract(n.result_json,'$.workState')='needs_input' THEN 2 ELSE 1 END,0
    FROM peer_outgoing_tasks n INDEXED BY peer_task_relationships
    JOIN peer_links l ON l.environment_id=n.environment_id AND l.secret_name=n.secret_name
    JOIN projection_threads p ON p.thread_id=n.parent_thread_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
    JOIN orchestration_v2_projection_runs r ON r.run_id=n.parent_run_id AND r.thread_id=n.parent_thread_id
    WHERE n.detached=0 AND r.status!='rolled_back' AND json_extract(n.result_json,'$.liveOwnerTaskId') IS NULL
      AND (n.child_thread_id IS NOT NULL OR n.finished=0)
  )
  SELECT parent AS parentThreadId,environment AS childEnvironmentId,child AS childThreadId,
    CASE max(priority) WHEN 2 THEN 'input' WHEN 1 THEN 'working' ELSE 'idle' END AS status,max(latest) AS checkBackground
  FROM edges GROUP BY parent,environment,child ORDER BY parent,environment,child`.pipe(
    Effect.map((rows) =>
      rows.map(({ checkBackground, ...row }): TaskRelationship => {
        if (!checkBackground || row.status !== "idle" || !row.childThreadId) return row;
        const background = wait(row.childThreadId);
        return background ? { ...row, status: background } : row;
      }),
    ),
  );

export const subscribeTaskRelationships = Effect.fn("TaskRelationships.subscribe")(function* (
  engine: Pick<OrchestrationEngineShape, "subscribeDomainEvents">,
  query: Pick<ProjectionSnapshotQueryShape, "linkedTaskFeed" | "getTaskRelationships">,
) {
  const unavailable = () =>
    new OrchestrationGetSnapshotError({ message: "Could not load task relationships." });
  if (!query.getTaskRelationships || !query.linkedTaskFeed) return yield* unavailable();
  const pending = yield* Queue.dropping<void>(1);
  const events = yield* engine.subscribeDomainEvents;
  yield* query.linkedTaskFeed.watch(null, pending);
  let children: Set<ThreadId> | undefined;
  let active = false;
  let linked = false;
  yield* events.pipe(
    Stream.runForEach((event) => {
      if (event.aggregateKind !== "thread") return Effect.void;
      const child = event.aggregateId as ThreadId;
      switch (event.type) {
        case "thread.turn-start-requested":
          if (!event.metadata.delegatedTask && children && !children.has(child)) return Effect.void;
          break;
        case "thread.message-sent":
          if (!event.payload.editedQueuedRunId && !event.payload.promotedRunId) return Effect.void;
          break;
        case "thread.activity-appended":
          if (
            (children && !children.has(child)) ||
            !/^(task|approval|user-input|provider\.(approval|user-input))\./.test(
              event.payload.activity.kind,
            )
          )
            return Effect.void;
          break;
        case "thread.session-set":
        case "thread.turn-diff-completed":
          if (children && !children.has(child)) return Effect.void;
          break;
        case "thread.meta-updated":
          if (!event.payload.workspaceMove) return Effect.void;
          break;
        case "thread.turn-interrupt-requested":
        case "thread.session-stop-requested":
        case "thread.archived":
        case "thread.unarchived":
        case "thread.deleted":
        case "thread.reverted":
          break;
        default:
          return Effect.void;
      }
      return Queue.offer(pending, undefined);
    }),
    Effect.forkScoped,
  );
  const read = query.getTaskRelationships().pipe(
    Effect.mapError(unavailable),
    Effect.tap((rows) =>
      Effect.sync(() => {
        active = rows.some((r) => r.status !== "idle");
        linked = rows.some((r) => r.childEnvironmentId !== null);
        children = new Set(
          rows.flatMap((row) =>
            row.childEnvironmentId === null && row.childThreadId ? [row.childThreadId] : [],
          ),
        );
      }),
    ),
  );
  const initial = yield* read;
  const refresh = Effect.gen(function* () {
    // Background work can end without a thread event. The CLI can unlink
    // a server outside this process even while both threads are idle.
    if (active || linked)
      yield* Queue.take(pending).pipe(Effect.timeoutOption(active ? "5 seconds" : "60 seconds"));
    else yield* Queue.take(pending);
    yield* Effect.sleep("75 millis");
    return yield* read;
  });
  return Stream.concat(Stream.make(initial), Stream.fromEffectRepeat(refresh)).pipe(
    Stream.changesWith((a: readonly TaskRelationship[], b: readonly TaskRelationship[]) =>
      Equal.equals(a, b),
    ),
  );
});
