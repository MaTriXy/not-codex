import { STOPPABLE_TASK_STATUSES } from "@notcodex/shared/backgroundTasks";
import type { LinkedTaskSummary, ThreadId, StopSubagentInput } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

type Row = Omit<
  LinkedTaskSummary,
  "background" | "archived" | "needsInput" | "stopping" | "offline"
> & {
  background: number;
  needsInput: number;
  stopping: number;
  offline: number;
};

const receiptOrder = (
  sql: SqlClient.SqlClient,
) => sql`n.finished,CASE WHEN json_extract(n.result_json,'$.status')='queued' THEN 1 ELSE 0 END,
        CASE WHEN n.finished=0 THEN n.rowid END,n.rowid DESC`;

// Validate and request cancellation in one write. A stale panel cannot stop
// a newer launch, a queued sibling or the owner of a live steer.
export const requestLinkedStop = (
  sql: SqlClient.SqlClient,
  input: StopSubagentInput,
) => sql`UPDATE peer_outgoing_tasks SET cancel_requested=1,next_check=0
      WHERE task_id=${input.taskId} AND parent_thread_id=${input.threadId}
      AND coalesce(json_extract(result_json,'$.runId'),task_id)=${input.launchId}
      AND coalesce(json_extract(result_json,'$.status'),'preparing') IN ${sql.in(STOPPABLE_TASK_STATUSES)}
      AND json_extract(result_json,'$.liveOwnerTaskId') IS NULL
      AND detached=0 AND finished=0 AND cancel_requested=0
      AND EXISTS (SELECT 1 FROM peer_links l WHERE l.environment_id=peer_outgoing_tasks.environment_id
        AND l.secret_name=peer_outgoing_tasks.secret_name)
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
        JOIN projection_threads p ON p.thread_id=r.thread_id AND p.deleted_at IS NULL
        WHERE r.run_id=peer_outgoing_tasks.parent_run_id AND r.thread_id=peer_outgoing_tasks.parent_thread_id)
      AND rowid=(SELECT n.rowid FROM peer_outgoing_tasks n INDEXED BY peer_open_panel_tasks
        WHERE n.parent_thread_id=peer_outgoing_tasks.parent_thread_id AND n.environment_id=peer_outgoing_tasks.environment_id
          AND coalesce(n.child_thread_id,n.task_id)=coalesce(peer_outgoing_tasks.child_thread_id,peer_outgoing_tasks.task_id)
          AND n.detached=0 AND n.finished=0 AND json_extract(n.result_json,'$.liveOwnerTaskId') IS NULL
        ORDER BY ${receiptOrder(sql)} LIMIT 1)
      RETURNING task_id`;

// Rank only receipts from this parent. An active run wins over queued work,
// then the oldest queued message, then the latest result. A live steer
// shares the target run until the receiver returns it unread.
export const readLinkedTasks = Effect.fn("LinkedTaskFeed.read")(function* (
  sql: SqlClient.SqlClient,
  thread: ThreadId,
) {
  const rows = yield* sql<Row>`WITH ranked AS (
    SELECT n.rowid AS ordinal, n.finished,n.task_id,n.child_thread_id,
      row_number() OVER (PARTITION BY n.environment_id,coalesce(n.child_thread_id,n.task_id) ORDER BY
        ${receiptOrder(sql)}) AS position
    FROM peer_outgoing_tasks n WHERE n.parent_thread_id=${thread} AND n.detached=0
    AND json_extract(n.result_json,'$.liveOwnerTaskId') IS NULL
  ), latest AS (
    SELECT *,row_number() OVER (PARTITION BY finished ORDER BY ordinal DESC) AS recent FROM ranked WHERE position=1
  )
  SELECT n.task_id AS taskId,n.environment_id AS environmentId,coalesce(l.label,n.environment_id) AS environmentLabel,
    n.child_thread_id AS childThreadId,n.parent_run_id AS parentRunId,
    coalesce(json_extract(n.result_json,'$.runId'),n.task_id) AS launchId,
    coalesce(n.panel_title,'Linked task') AS title,coalesce(n.panel_role,'') AS role,
    coalesce(n.panel_model,'') AS model,coalesce(n.requested_at,r.requested_at) AS requestedAt,
    n.started_at AS startedAt,n.completed_at AS completedAt,
    coalesce(json_extract(n.result_json,'$.status'),'preparing') AS status,
    json_extract(n.result_json,'$.workState')='needs_input' AS needsInput,
    n.finished=0 AND json_extract(n.result_json,'$.status')='completed' AS background,
    n.finished=0 AND n.cancel_requested=1 AS stopping,
    n.finished=0 AND (n.failures>0 OR l.environment_id IS NULL) AS offline,
    substr(json_extract(n.result_json,'$.summary'),1,512) AS summary
  FROM latest a JOIN peer_outgoing_tasks n ON n.rowid=a.ordinal
  JOIN orchestration_v2_projection_runs r ON r.run_id=n.parent_run_id AND r.thread_id=n.parent_thread_id
  JOIN projection_threads p ON p.thread_id=r.thread_id AND p.deleted_at IS NULL
  LEFT JOIN peer_links l ON l.environment_id=n.environment_id AND l.secret_name=n.secret_name
  WHERE a.finished=0 OR a.recent<=40 OR n.deliver_after>=0 ORDER BY a.ordinal`;
  return rows.map(({ needsInput, background, offline, stopping, ...row }) => ({
    ...row,
    needsInput: !!needsInput,
    background: !!background,
    offline: !!offline,
    stopping: !!stopping,
    archived: false,
  }));
});

// A peer receipt has no local thread event. Wake only observers of this
// parent, using their existing coalescing queue and subscription lifetime.
export function makeLinkedTaskFeed(sql: SqlClient.SqlClient) {
  const observers = new Map<ThreadId | null, Set<Queue.Queue<void>>>();
  const watch = (id: ThreadId | null, queue: Queue.Queue<void>) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const set = observers.get(id) ?? new Set<Queue.Queue<void>>();
        set.add(queue);
        observers.set(id, set);
        return set;
      }),
      (set) =>
        Effect.sync(() => {
          set.delete(queue);
          if (set.size === 0) observers.delete(id);
        }),
    );
  const changed = (id: ThreadId) =>
    Effect.sync(() => {
      for (const queue of observers.get(id) ?? []) Queue.offerUnsafe(queue, undefined);
      for (const queue of observers.get(null) ?? []) Queue.offerUnsafe(queue, undefined);
    });
  const stop = Effect.fn("LinkedTaskFeed.stop")(function* (input: StopSubagentInput) {
    const [row] = yield* requestLinkedStop(sql, input);
    if (!row) return "unavailable" as const;
    yield* changed(input.threadId);
    return "pending" as const;
  });
  return { watch, changed, stop };
}
