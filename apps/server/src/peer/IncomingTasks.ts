import { ServerSettingsService } from "../serverSettings.ts";
import { receivedQuestions } from "./ReceivedQuestions.ts";
import { decodeQuestion, matchAnswers } from "../orchestration-v2/DelegatedQuestions.ts";
import type { PeerQuestion } from "./TaskProtocol.ts";
import * as Crypto from "effect/Crypto";
import { planFollowUp, followUpDispatch } from "../orchestration-v2/DelegatedFollowUp.ts";
import { peerSource } from "./FollowUp.ts";
import { PeerSend } from "./TaskProtocol.ts";
import * as Option from "effect/Option";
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
  requestedOptions,
} from "../orchestration-v2/DelegationCatalog.ts";
import { peerCrypto } from "./PeerAuth.ts";
import { makeTaskGrant } from "./TaskGrant.ts";
import {
  PeerTaskRequest,
  type PeerTaskOperation,
  type TaskResult,
  taskFinished,
} from "./TaskProtocol.ts";
const encodeSend = Schema.encodeEffect(Schema.fromJsonString(PeerSend));
const encode = Schema.encodeEffect(Schema.fromJsonString(PeerTaskRequest));
const refuse = (message: string) => new PeerLinkError({ reason: "disabled", message });

export const makeIncomingTasks = Effect.gen(function* () {
  const grants = yield* makeTaskGrant;
  const sql = yield* SqlClient.SqlClient;
  const questions = receivedQuestions(sql);
  const crypto = yield* Crypto.Crypto;
  const engine = yield* OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery;
  const catalog = yield* makeDelegationCatalog;
  const settings = yield* ServerSettingsService;
  const preferences = yield* makeDelegationModelPreferences;
  const { digest } = yield* peerCrypto;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lookup = Effect.fn("IncomingTasks.lookup")(function* (clientId: string, taskId: string) {
    const [row] = yield* sql<{
      childThreadId: ThreadId;
      runId: RunId;
      model: string | null;
      fingerprint: string;
      messageId: MessageId | null;
      delivery: TaskResult["delivery"] | null;
      liveOwnerTaskId: string | null;
      read: number | null;
      failed: number;
      status: OrchestrationV2RunStatus;
      needsInput: number;
      summary: string | null;
      latest: number;
    }>`
 SELECT i.thread_id AS childThreadId,i.run_id AS runId,i.fingerprint,r.status,
 json_extract(r.payload_json,'$.modelSelection.model') AS model,
 i.message_id AS messageId,i.delivery,i.live_owner_task AS liveOwnerTaskId,
 json_extract(o.payload_json,'$.read') AS read,o.status='failed' AS failed,
 ${taskNeedsInput(sql)} AS needsInput,${taskReport(sql)} AS summary,
 NOT EXISTS(SELECT 1 FROM orchestration_v2_projection_runs later WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal) AS latest
 FROM peer_received_tasks i
 LEFT JOIN orchestration_v2_effect_outbox o ON o.effect_id=i.receipt_event_id
 JOIN orchestration_v2_projection_runs r ON r.thread_id=i.thread_id AND r.run_id=i.run_id
 JOIN projection_threads t ON t.thread_id=i.thread_id AND t.deleted_at IS NULL
 JOIN peer_task_grants g ON g.client_id=i.client_id AND g.project_id=t.project_id
 LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
 WHERE i.client_id=${clientId} AND i.task_id=${taskId} AND i.detached=0
 ORDER BY a.attempt_ordinal DESC LIMIT 1`;
    if (!row) return;
    if (row.failed && row.liveOwnerTaskId)
      return yield* refuse("The provider could not deliver the instruction.");
    const background =
      row.latest && row.status === "completed"
        ? query.getBackgroundWait?.(row.childThreadId)
        : null;
    const ids =
      row.status === "running" && row.needsInput && !row.liveOwnerTaskId
        ? yield* questions.list(clientId, taskId)
        : [];
    const result: TaskResult = {
      ...(row.model ? { model: row.model } : {}),
      ...(ids.length ? { pendingQuestionRequestIds: ids } : {}),
      taskId,
      childThreadId: row.childThreadId,
      ...(row.messageId && row.delivery
        ? { messageId: row.messageId, delivery: row.delivery }
        : {}),
      ...(row.liveOwnerTaskId ? { liveOwnerTaskId: row.liveOwnerTaskId } : {}),
      ...(row.delivery === "steered" ? { read: row.read === 1 } : {}),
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
      // A supervised caller cannot supply options. The receiving server
      // can still apply its own saved model controls within the grant.
      if (runtimeMode !== "full-access" && requestedOptions(target)?.length)
        return yield* refuse("Use the default model options for supervised remote tasks.");
      const candidates = yield* catalog(false, target);
      const project = yield* query
        .getProjectShellById(projectId)
        .pipe(Effect.mapError(() => refuse("Could not read the granted project.")));
      if (Option.isNone(project)) return yield* refuse("The granted project is unavailable.");
      const defaults = yield* settings.getSettings.pipe(
        Effect.mapError(() => refuse("Could not read the default model.")),
      );
      const selected = resolveChildSelection(candidates, undefined, target, yield* preferences(), [
        project.value.defaultModelSelection,
        defaults.defaultModelSelection,
      ]);
      if (typeof selected === "string") return yield* refuse(selected);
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
  const send = Effect.fn("IncomingTasks.send")(function* (clientId: string, input: PeerSend) {
    const { taskId, threadId, sourceTaskId, senderMode } = input;
    const fingerprint = yield* digest(yield* encodeSend(input));
    const existing = yield* lookup(clientId, taskId);
    if (!existing) {
      const grant = yield* grants.read(clientId);
      const plan = yield* planFollowUp(sql, input, (running) =>
        peerSource(sql, clientId, threadId, sourceTaskId, running),
      );
      const child = yield* query.getThreadShellById(threadId);
      if (
        !grant ||
        !plan ||
        Option.isNone(child) ||
        child.value.projectId !== grant.projectId ||
        !allowedModes(grant.mode, senderMode).includes(child.value.runtimeMode)
      )
        return yield* refuse("The link no longer owns this thread.");
      const { origin: previous, delivery, active } = plan;
      if (delivery === "restarted" && !active?.turnId)
        return yield* refuse("No active provider turn. Queue a separate turn.");
      const key = yield* digest(clientId + ":" + taskId);
      const messageId = MessageId.make("peer-instruction-" + key);
      const joined = active?.turnId
        ? { runId: active.runId, turnId: active.turnId, taskId: active.taskId }
        : undefined;
      yield* engine
        .dispatch(
          {
            type: "message.dispatch",
            commandId: CommandId.make("peer-send-" + key),
            threadId,
            messageId,
            text: input.message,
            createdBy: "agent",
            creationSource: "delegation",
            attachments: [],
            ...(input.freshContext ? { freshContext: true } : {}),
            dispatchMode: followUpDispatch(delivery, joined?.runId ?? previous.runId),
          },
          {
            peerStart: {
              clientId,
              taskId,
              fingerprint,
              root: grant.root,
              projectId: grant.projectId,
              runtimeMode: child.value.runtimeMode,
              followUp: {
                messageId,
                sourceTaskId,
                previousRunId: previous.runId,
                senderMode,
                delivery,
                ...(joined ? { live: joined } : {}),
              },
            },
          },
        )
        .pipe(
          // Delivery can change between identical retries. Require the same
          // client, fingerprint and child on the stored receipt below.
          Effect.catchTag("OrchestrationCommandIdConflictError", () => Effect.void),
        );
    }
    const accepted = existing ?? (yield* lookup(clientId, taskId));
    if (
      !accepted ||
      accepted.fingerprint !== fingerprint ||
      accepted.result.childThreadId !== threadId
    )
      return yield* refuse("This request ID belongs to another message.");
    return accepted.result;
  });
  const handle = Effect.fn("IncomingTasks.handle")(function* (
    clientId: string,
    operation: PeerTaskOperation,
  ) {
    if (!(yield* grants.read(clientId)))
      return yield* refuse("Task access requires a project grant.");
    if (operation.name === "notcodex_thread_send")
      return yield* send(clientId, operation.arguments);
    if (operation.name === "delegate_task") return yield* start(clientId, operation.arguments);
    const { taskId } = operation.arguments;
    if (operation.name === "task_cancel")
      yield* sql`INSERT OR IGNORE INTO peer_task_stops(client_id,task_id) VALUES(${clientId},${taskId})`;
    const row = yield* lookup(clientId, taskId);
    if (!row) return yield* refuse("Unknown task for this link.");
    const task = row.result;
    // A queued message can join another run while cancellation is in flight.
    // Its old receipt must never stop the turn that accepted the message.
    if (operation.name === "task_status" || task.liveOwnerTaskId || taskFinished(task.status))
      return task;
    yield* stopIncoming(engine, task.childThreadId, task.runId, task.status === "queued").pipe(
      Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void),
    );
    return (yield* lookup(clientId, taskId))?.result ?? task;
  });
  const question = Effect.fn("IncomingTasks.question")(function* (
    clientId: string,
    input: PeerQuestion,
  ) {
    const { taskId, threadId, requestId, action, answers } = input;
    if (!(yield* grants.read(clientId))) return yield* refuse("No project grant.");
    const data = yield* questions.read(clientId, taskId, threadId, requestId);
    const item = data ? Option.getOrUndefined(decodeQuestion(data)) : undefined;
    if (!item) return yield* refuse("Question closed.");
    if (action === "read") return { requestId, questions: item.questions };
    const matched = answers && matchAnswers(item.questions, answers);
    if (!matched) return yield* refuse("Answer each question ID exactly once.");
    const { sequence } = yield* engine.dispatch(
      {
        type: "thread.user-input.respond",
        threadId,
        requestId: item.requestId,
        answers: matched,
        createdAt: DateTime.formatIso(yield* DateTime.now),
        commandId: CommandId.make("peer-answer-" + (yield* crypto.randomUUIDv4)),
      },
      { peerAnswer: { clientId, taskId, questionId: requestId } },
    );
    return { sequence };
  });
  return { handle, grants, question };
});

export const stopIncoming = (
  engine: OrchestrationEngineService["Service"],
  threadId: ThreadId,
  runId: RunId,
  queued = false,
) =>
  engine.dispatch(
    queued
      ? {
          type: "queued-run.cancel",
          threadId,
          runId,
          commandId: CommandId.make("peer-cancel-queued-" + runId),
        }
      : {
          type: "run.interrupt",
          threadId,
          runId,
          reason: "Remote task cancelled",
          commandId: CommandId.make("peer-cancel-" + runId),
        },
  );
