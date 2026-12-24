import { readLinkedTasks } from "../peer/LinkedTaskFeed.ts";
import { readActiveRun } from "./RunProjection.ts";
import { stillDelegated } from "./DelegatedFollowUp.ts";
import {
  type BackgroundTaskWait,
  type CommandId,
  type DelegatedTaskSnapshot,
  type DelegatedTaskSummary,
  OrchestrationGetSnapshotError,
  RunId,
  type StopSubagentInput,
  type StopSubagentResult,
  type ThreadId,
} from "@notcodex/contracts";
import { STOPPABLE_TASK_STATUSES, isLiveDelegatedTask } from "@notcodex/shared/backgroundTasks";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { taskReport, taskNeedsInput } from "./TaskNoticeStore.ts";

type Row = Omit<DelegatedTaskSummary, "needsInput" | "archived" | "background"> & {
  needsInput: number;
  archived: number;
  latest: number;
};

const taskOrder = (
  sql: SqlClient.SqlClient,
) => sql`CASE WHEN r.status IN ('preparing','starting','running','waiting') THEN 0
             WHEN r.status='queued' THEN 1 ELSE 2 END,
        CASE WHEN r.status='queued' THEN r.ordinal END,e.sequence DESC`;
const ownedLaunch = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) => sql`e.event_type='thread.turn-start-requested' AND json_valid(e.metadata_json)
      AND e.command_id GLOB 'delegate-*' AND ${stillDelegated(sql)}
      AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${threadId}
      AND NOT EXISTS (SELECT 1 FROM orchestration_events newer INDEXED BY idx_task_thread_lifetime
        WHERE newer.aggregate_kind='thread' AND newer.stream_id IN (${threadId},e.stream_id)
          AND newer.sequence>e.sequence AND newer.event_type IN ('thread.deleted','thread.created'))`;

// Match the same launch the panel displays. Start with one child and rank only
// open work. A queued follow-up cannot take the place of an active launch.
export const delegatedStopTarget = (sql: SqlClient.SqlClient, input: StopSubagentInput) =>
  sql<Pick<DelegatedTaskSummary, "childThreadId" | "status">>`SELECT childThreadId,status FROM (
    SELECT r.thread_id AS childThreadId, r.status, e.event_id, e.command_id
    FROM orchestration_v2_projection_runs r INDEXED BY orchestration_v2_projection_runs_thread_status_idx
    CROSS JOIN orchestration_events e ON e.event_id=r.run_id AND e.stream_id=r.thread_id
    JOIN projection_threads child ON child.thread_id=r.thread_id AND child.deleted_at IS NULL AND child.archived_at IS NULL
    JOIN projection_threads parent ON parent.thread_id=${input.threadId} AND parent.project_id=child.project_id AND parent.deleted_at IS NULL
    WHERE r.thread_id=(SELECT thread_id FROM orchestration_v2_projection_runs WHERE run_id=${input.launchId})
      AND r.status IN ('preparing','queued','starting','running','waiting')
      AND ${ownedLaunch(sql, input.threadId)}
    ORDER BY ${taskOrder(sql)} LIMIT 1
  ) WHERE command_id=${input.taskId} AND event_id=${input.launchId} AND status IN ${sql.in(STOPPABLE_TASK_STATUSES)}`;

// A later message in a child thread is independent. Follow the launch event
// through its run and last attempt even when the title or provider changes.
export const readDelegatedTasks = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  wait: (child: ThreadId) => BackgroundTaskWait | null,
) =>
  Effect.gen(function* () {
    const rows = yield* sql<Row>`WITH history AS (
    SELECT e.event_id, e.command_id, e.stream_id, e.sequence, e.metadata_json,
      r.status IN ('preparing','queued','starting','running','waiting') AS live,
      row_number() OVER (PARTITION BY e.stream_id ORDER BY
        ${taskOrder(sql)}) AS childRank
    FROM orchestration_events e
    JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id AND r.thread_id=e.stream_id
    JOIN projection_threads child ON child.thread_id=e.stream_id AND child.deleted_at IS NULL
    JOIN projection_threads parent ON parent.thread_id=${threadId} AND parent.project_id=child.project_id
      AND parent.deleted_at IS NULL
    WHERE ${ownedLaunch(sql, threadId)}
  ), launches AS (
    SELECT *,row_number() OVER (PARTITION BY live ORDER BY sequence DESC) AS recent
    FROM history WHERE childRank=1
  )
  SELECT e.command_id AS taskId, e.event_id AS launchId, e.stream_id AS childThreadId,
    json_extract(e.metadata_json,'$.delegatedTask.parentRunId') AS parentRunId,
    json_extract(e.metadata_json,'$.delegatedTask.role') AS role,
    t.title, t.archived_at IS NOT NULL AS archived,
    json_extract(r.payload_json,'$.modelSelection.model') AS model,
    r.status,r.requested_at AS requestedAt,
    json_extract(r.payload_json,'$.startedAt') AS startedAt,
    json_extract(r.payload_json,'$.completedAt') AS completedAt,
    ${taskNeedsInput(sql)} AS needsInput,
    NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs newer
      WHERE newer.thread_id=r.thread_id AND newer.ordinal>r.ordinal) AS latest,
    ${taskReport(sql, 512)} AS summary
  FROM launches e
  JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id
  JOIN projection_threads t ON t.thread_id=e.stream_id
  LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
    AND a.attempt_ordinal=(SELECT MAX(attempt_ordinal) FROM orchestration_v2_projection_run_attempts WHERE run_id=r.run_id)
  WHERE e.live OR e.recent<=40 OR EXISTS (SELECT 1 FROM orchestration_v2_pending_task_notices n WHERE n.task_id=e.command_id)
  ORDER BY e.sequence`;
    const tasks = rows.map(({ latest, needsInput, archived, ...row }) => {
      const background = latest && row.status === "completed" ? wait(row.childThreadId) : null;
      return {
        ...row,
        archived: !!archived,
        needsInput: !!needsInput || background === "input",
        background: !!background,
      };
    });
    const linkedTasks = yield* readLinkedTasks(sql, threadId);
    const activeParent =
      tasks.some(isLiveDelegatedTask) || linkedTasks.some(isLiveDelegatedTask)
        ? yield* readActiveRun(sql, threadId)
        : undefined;
    return {
      threadId,
      ...(activeParent ? { activeParent } : {}),
      tasks,
      ...(linkedTasks.length ? { linkedTasks } : {}),
    } satisfies DelegatedTaskSnapshot;
  });

type FeedQuery = Pick<ProjectionSnapshotQueryShape, "getDelegatedTasks" | "linkedTaskFeed">;
export const subscribeDelegatedTasks = Effect.fn("DelegatedTaskFeed.subscribe")(function* (
  threadId: ThreadId,
  engine: Pick<OrchestrationEngineShape, "subscribeDomainEvents">,
  query: FeedQuery,
) {
  const unavailable = () =>
    new OrchestrationGetSnapshotError({ message: "Could not read delegated tasks." });
  const read = query.getDelegatedTasks;
  if (!read) return yield* unavailable();
  // Subscribe before the initial read. A burst of child events invalidates
  // one snapshot. Token deltas never issue a database query.
  const events = yield* engine.subscribeDomainEvents;
  const pending = yield* Queue.dropping<void>(1);
  if (query.linkedTaskFeed) yield* query.linkedTaskFeed.watch(threadId, pending);
  let children = new Set<ThreadId>();
  let active = false;
  yield* events.pipe(
    Stream.runForEach((event) => {
      if (event.aggregateKind !== "thread") return Effect.void;
      const child = event.aggregateId as ThreadId;
      if (
        event.type === "thread.turn-start-requested" &&
        event.metadata.delegatedTask?.parentThreadId === threadId
      ) {
        children.add(child);
        return Queue.offer(pending, undefined);
      }
      if (child === threadId) {
        if (
          (active && event.type === "thread.session-set") ||
          event.type === "thread.deleted" ||
          event.type === "thread.reverted" ||
          (event.type === "thread.meta-updated" && event.payload.workspaceMove)
        )
          return Queue.offer(pending, undefined);
        return Effect.void;
      }
      if (!children.has(child)) return Effect.void;
      if (
        event.type === "thread.message-sent" &&
        !event.payload.streaming &&
        event.payload.role === "assistant"
      )
        return Queue.offer(pending, undefined);
      if (
        event.type === "thread.activity-appended" &&
        !/^(task\.(started|updated|completed)$|approval\.|user-input\.|provider\.(approval|user-input)\.)/.test(
          event.payload.activity.kind,
        )
      )
        return Effect.void;
      switch (event.type) {
        case "thread.session-set":
        case "thread.activity-appended":
        case "thread.turn-start-requested":
        case "thread.turn-interrupt-requested":
        case "thread.turn-diff-completed":
        case "thread.meta-updated":
        case "thread.archived":
        case "thread.unarchived":
        case "thread.deleted":
        case "thread.reverted":
          return Queue.offer(pending, undefined);
        default:
          return Effect.void;
      }
    }),
    Effect.forkScoped,
  );
  const snapshot = read(threadId).pipe(
    Effect.mapError(unavailable),
    Effect.tap((value) =>
      Effect.sync(() => {
        children = new Set(value.tasks.map((task) => task.childThreadId));
        active =
          value.tasks.some(isLiveDelegatedTask) || !!value.linkedTasks?.some(isLiveDelegatedTask);
      }),
    ),
  );
  const initial = yield* snapshot;
  const refresh = Effect.gen(function* () {
    // Outbox acknowledgements and background liveness can change without
    // another domain event. Only poll while the parent has live work.
    if (active) yield* Queue.take(pending).pipe(Effect.timeoutOption("5 seconds"));
    else yield* Queue.take(pending);
    yield* Effect.sleep("75 millis");
    return yield* snapshot;
  });
  return Stream.concat(Stream.make(initial), Stream.fromEffectRepeat(refresh)).pipe(
    Stream.changesWith((a: DelegatedTaskSnapshot, b: DelegatedTaskSnapshot) => Equal.equals(a, b)),
  );
});

export const stopDelegatedTask = Effect.fn("DelegatedTaskFeed.stop")(function* (
  input: StopSubagentInput,
  commandId: CommandId,
  engine: Pick<OrchestrationEngineShape, "dispatch">,
  query: Pick<ProjectionSnapshotQueryShape, "getDelegatedStopTarget" | "linkedTaskFeed">,
) {
  if (input.taskId.startsWith("remote-")) {
    if (!query.linkedTaskFeed) return "unavailable" as const;
    return yield* query.linkedTaskFeed.stop(input);
  }
  if (!query.getDelegatedStopTarget) return "unavailable" as const;
  const task = yield* query.getDelegatedStopTarget(input);
  if (!task) return "unavailable" as const;
  yield* engine.dispatch(
    {
      type: task.status === "queued" ? "queued-run.cancel" : "run.interrupt",
      commandId,
      threadId: task.childThreadId,
      runId: RunId.make(input.launchId),
    },
    { parentTaskStop: input.threadId },
  );
  return "pending" as const satisfies StopSubagentResult;
});
