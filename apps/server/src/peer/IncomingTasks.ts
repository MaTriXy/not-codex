import {
  CommandId,
  MessageId,
  ThreadId,
  PeerLinkError,
  type RunId,
  type OrchestrationV2RunStatus,
} from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ChildProcessSpawner } from "effect/unstable/process";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { taskWorktree } from "../orchestration-v2/TaskWorkspace.ts";
import { taskReport, taskNeedsInput } from "../orchestration-v2/TaskNoticeStore.ts";
import {
  allowedModes,
  makeDelegationCatalog,
  makeDelegationModelPreferences,
  resolveChildSelection,
} from "../orchestration-v2/DelegationCatalog.ts";
import { peerCrypto } from "./PeerAuth.ts";
import { makeTaskGrant } from "./TaskGrant.ts";
import {
  PeerTaskRequest,
  type PeerTaskOperation,
  type TaskResult,
  taskFinished,
} from "./TaskProtocol.ts";
const encode = Schema.encodeEffect(Schema.fromJsonString(PeerTaskRequest));
const refuse = (message: string) => new PeerLinkError({ reason: "disabled", message });

export const makeIncomingTasks = Effect.gen(function* () {
  const grants = yield* makeTaskGrant;
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery;
  const catalog = yield* makeDelegationCatalog;
  const preferences = yield* makeDelegationModelPreferences;
  const { digest } = yield* peerCrypto;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lookup = Effect.fn("IncomingTasks.lookup")(function* (clientId: string, taskId: string) {
    const [row] = yield* sql<{
      childThreadId: ThreadId;
      runId: RunId;
      fingerprint: string;
      status: OrchestrationV2RunStatus;
      needsInput: number;
      summary: string | null;
      latest: number;
    }>`
 SELECT i.thread_id AS childThreadId,i.run_id AS runId,i.fingerprint,r.status,
 ${taskNeedsInput(sql)} AS needsInput,${taskReport(sql)} AS summary,
 NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal) AS latest
 FROM peer_received_tasks i
 JOIN orchestration_v2_projection_runs r ON r.thread_id=i.thread_id AND r.run_id=i.run_id
 JOIN projection_threads t ON t.thread_id=i.thread_id AND t.deleted_at IS NULL
 JOIN peer_task_grants g ON g.client_id=i.client_id AND g.project_id=t.project_id
 LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
 WHERE i.client_id=${clientId} AND i.task_id=${taskId}
 ORDER BY a.attempt_ordinal DESC LIMIT 1`;
    if (!row) return;
    const background =
      row.latest && row.status === "completed"
        ? query.getBackgroundWait?.(row.childThreadId)
        : null;
    const result: TaskResult = {
      taskId,
      childThreadId: row.childThreadId,
      runId: row.runId,
      status: row.status,
      workState: background
        ? background === "input"
          ? "needs_input"
          : "working"
        : taskFinished(row.status)
          ? "result_available"
          : row.needsInput
            ? "needs_input"
            : "working",
      ...(row.summary ? { summary: row.summary } : {}),
    };
    return { fingerprint: row.fingerprint, result };
  });
  const start = Effect.fn("IncomingTasks.start")(function* (
    clientId: string,
    request: PeerTaskRequest,
  ) {
    const { taskId, projectId, runtimeMode, target } = request;
    const grant = yield* grants.read(clientId);
    if (
      !grant ||
      grant.projectId !== projectId ||
      !allowedModes(grant.mode, grant.mode).includes(runtimeMode)
    )
      return yield* refuse("This project or access level is outside the link grant.");
    const fingerprint = yield* digest(yield* encode(request));
    const existing = yield* lookup(clientId, taskId);
    if (!existing) {
      const candidates = yield* catalog(false, target);
      const selected = resolveChildSelection(candidates, undefined, target, yield* preferences());
      if (typeof selected === "string") return yield* refuse(selected);
      // Agent-specific mode selections can bypass a supervised provider's defaults.
      if (runtimeMode !== "full-access" && selected.options?.length)
        return yield* refuse("Use the default model options for supervised remote tasks.");
      const key = yield* digest(clientId + ":" + taskId);
      const workspaceStrategy =
        request.isolation === "worktree"
          ? yield* taskWorktree(spawner, grant.root, key)
          : { type: "root" as const };
      if (!workspaceStrategy) return yield* refuse("The project has no committed revision.");
      yield* engine.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make("peer-start-" + key),
          threadId: ThreadId.make("peer-task-" + key),
          messageId: MessageId.make("peer-instruction-" + key),
          text: request.task,
          createdBy: "agent",
          creationSource: "delegation",
          attachments: [],
          dispatchMode: {
            type: "defer_start",
            workspaceStrategy,
            runSetupScript: false,
            createThread: {
              projectId,
              modelSelection: selected,
              title: request.title ?? request.task.slice(0, 80).trim(),
              runtimeMode,
              interactionMode: request.interactionMode,
              createdAt: DateTime.formatIso(yield* DateTime.now),
            },
          },
        },
        { peerStart: { clientId, taskId, fingerprint, root: grant.root, projectId, runtimeMode } },
      );
    }
    const accepted = existing ?? (yield* lookup(clientId, taskId));
    if (!accepted || accepted.fingerprint !== fingerprint)
      return yield* refuse("This request ID belongs to a different task.");
    return accepted.result;
  });
  const handle = Effect.fn("IncomingTasks.handle")(function* (
    clientId: string,
    operation: PeerTaskOperation,
  ) {
    if (!(yield* grants.read(clientId)))
      return yield* refuse("Task access requires a project grant.");
    if (operation.name === "delegate_task") return yield* start(clientId, operation.arguments);
    const { taskId } = operation.arguments;
    if (operation.name === "task_cancel")
      yield* sql`INSERT OR IGNORE INTO peer_task_stops(client_id,task_id) VALUES(${clientId},${taskId})`;
    const row = yield* lookup(clientId, taskId);
    if (!row) return yield* refuse("Unknown task for this link.");
    const task = row.result;
    if (operation.name === "task_status" || taskFinished(task.status)) return task;
    yield* stopIncoming(engine, task.childThreadId, task.runId).pipe(
      Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void),
    );
    return (yield* lookup(clientId, taskId))?.result ?? task;
  });
  return { handle, grants };
});

export const stopIncoming = (
  engine: OrchestrationEngineService["Service"],
  threadId: ThreadId,
  runId: RunId,
) =>
  engine.dispatch({
    type: "run.interrupt",
    threadId,
    runId,
    reason: "Remote task cancelled",
    commandId: CommandId.make("peer-cancel-" + runId),
  });
