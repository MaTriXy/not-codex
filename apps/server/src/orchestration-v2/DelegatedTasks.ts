import { ServerSettingsService } from "../serverSettings.ts";
import {
  EnvironmentId,
  CommandId,
  MessageId,
  ThreadId,
  RunId,
  TrimmedNonEmptyString,
  RuntimeMode,
  ProviderInteractionMode,
  DelegatedTaskOrigin,
  OrchestrationV2RunStatus,
  type ThreadLaunchWorkspaceStrategy,
} from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { taskWorktree } from "./TaskWorkspace.ts";
import { TaskResult, taskFinished } from "../peer/TaskProtocol.ts";
export { TaskResult } from "../peer/TaskProtocol.ts";
import { ChildProcessSpawner } from "effect/unstable/process";
import { currentSessionAccess } from "../mcp/McpProviderSession.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { modelSelectionsEqual } from "@notcodex/shared/model";
import {
  DelegationTarget,
  makeDelegationModelPreferences,
  makeDelegationCatalog,
  requestedOptions,
  describeProviders,
  resolveChildSelection,
  allowedModes,
  type CapabilityInput,
  type CapabilityResult,
} from "./DelegationCatalog.ts";
import {
  makeDelegatedQuestions,
  matchAnswers,
  type PendingRequestInput,
  type PendingRequestResult,
} from "./DelegatedQuestions.ts";
import { taskReport, taskNeedsInput } from "./TaskNoticeStore.ts";
import {
  planFollowUp,
  followUpDispatch,
  followUpSource,
  stillDelegated,
} from "./DelegatedFollowUp.ts";
import { makeProviderCaller, type ProviderCaller } from "./WorktreeHandoff.ts";

export const taskAccess = currentSessionAccess("delegation");
const strict = { parseOptions: { onExcessProperty: "error" as const } };
export const ThreadSendInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: ThreadId,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  clientRequestId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  freshContext: Schema.optionalKey(Schema.Boolean),
}).annotate(strict);

export const DelegateInput = Schema.Struct({
  task: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  clientRequestId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  mode: Schema.optional(Schema.Literals(["async", "wait"])),
  timeoutMs: Schema.optional(Schema.Finite),
  role: Schema.optional(DelegatedTaskOrigin.fields.role),
  isolation: Schema.optional(Schema.Literals(["shared", "worktree"])),
  runtimeMode: Schema.optional(Schema.Union([RuntimeMode, Schema.Literal("inherit")])),
  interactionMode: Schema.optional(
    Schema.Union([ProviderInteractionMode, Schema.Literal("inherit")]),
  ),
  target: Schema.optional(
    Schema.Union([DelegationTarget, Schema.fromJsonString(DelegationTarget)]),
  ),
}).annotate(strict);

export const ThreadSendResult = Schema.Struct({
  ...TaskResult.fields,
  messageId: MessageId,
  read: Schema.optionalKey(Schema.Boolean),
  delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
});
export class DelegatedTaskError extends Schema.TaggedErrorClass<DelegatedTaskError>()(
  "DelegatedTaskError",
  { message: Schema.String },
) {}
const fail = (message: string) => Effect.fail(new DelegatedTaskError({ message }));
export const makeDelegatedTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const questions = yield* makeDelegatedQuestions;
  const engine = yield* OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery;
  const caller = yield* makeProviderCaller;
  const catalog = yield* makeDelegationCatalog;
  const settings = yield* ServerSettingsService;
  const delegationModelPreferences = yield* makeDelegationModelPreferences;
  const crypto = yield* Crypto.Crypto;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const digest = (values: unknown[]) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(JSON.stringify(values)))
      .pipe(Effect.map(Encoding.encodeHex));
  const owner = Effect.fn("DelegatedTasks.owner")(function* (scope: McpInvocationScope) {
    if (!taskAccess.canAccess(scope))
      return yield* fail("This provider session no longer owns the thread.");
    const row = yield* query.getThreadShellById(scope.threadId);
    if (
      Option.isNone(row) ||
      row.value.archivedAt ||
      row.value.modelSelection.instanceId !== scope.providerInstanceId ||
      row.value.session?.providerInstanceId !== scope.providerInstanceId
    )
      return yield* fail("Delegation requires an active parent thread.");
    return row.value;
  });
  // The original command owns exactly one initial run. Never follow the latest
  // run in the child thread: it may now belong to a human follow-up.
  const lookup = Effect.fn("DelegatedTasks.lookup")(function* (
    scope: McpInvocationScope,
    taskId: string,
  ) {
    const [row] = yield* sql<{
      childThreadId: ThreadId;
      runId: RunId;
      status: OrchestrationV2RunStatus;
      fingerprint: string;
      needsInput: number;
      latest: number;
      summary: string | null;
    }>`SELECT e.stream_id AS childThreadId,r.run_id AS runId,r.status,
     json_extract(e.metadata_json,'$.delegatedTask.fingerprint') AS fingerprint,
     ${taskNeedsInput(sql)} AS needsInput,
     NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs later
       WHERE later.thread_id=r.thread_id AND later.ordinal>r.ordinal) AS latest,
     ${taskReport(sql)} AS summary
     FROM orchestration_events e
     JOIN orchestration_v2_projection_runs r ON r.run_id=e.event_id AND r.thread_id=e.stream_id
     JOIN projection_threads t ON t.thread_id=e.stream_id AND t.deleted_at IS NULL
     JOIN projection_threads parent ON parent.thread_id=${scope.threadId} AND parent.project_id=t.project_id
       AND parent.deleted_at IS NULL
     LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
     WHERE e.command_id=${taskId} AND ${stillDelegated(sql)} AND e.event_type='thread.turn-start-requested'
       AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${scope.threadId}
       AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=${scope.providerInstanceId}
       AND NOT EXISTS (SELECT 1 FROM orchestration_events newer
         WHERE newer.aggregate_kind='thread' AND newer.stream_id IN (${scope.threadId},e.stream_id)
          AND newer.sequence>e.sequence AND newer.event_type IN ('thread.deleted','thread.created'))
     ORDER BY a.attempt_ordinal DESC LIMIT 1`;
    if (!row) return;
    const background =
      row.status === "completed" && row.latest
        ? query.getBackgroundWait?.(row.childThreadId)
        : null;
    const pending =
      row.status === "running" && row.needsInput
        ? yield* questions.list(scope.threadId, scope.providerInstanceId, row.childThreadId)
        : [];
    const result: typeof TaskResult.Type = {
      ...(pending.length ? { pendingQuestionRequestIds: pending } : {}),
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
    return { result, fingerprint: row.fingerprint };
  });
  const acknowledge = (taskId: string) =>
    sql`DELETE FROM orchestration_v2_pending_task_notices WHERE task_id=${taskId}`;
  const status = Effect.fn("DelegatedTasks.status")(function* (
    scope: McpInvocationScope,
    taskId: string,
    waiting = false,
  ) {
    yield* owner(scope);
    const row = yield* lookup(scope, taskId);
    if (!row || !taskAccess.canAccess(scope)) return yield* fail("Unknown delegated task.");
    if (row.result.workState === "result_available") yield* acknowledge(taskId);
    if (row.result.pendingQuestionRequestIds)
      yield* questions.acknowledge(row.result.pendingQuestionRequestIds, waiting);
    return row.result;
  });

  const active = Effect.fn("DelegatedTasks.active")(function* (scope: McpInvocationScope) {
    const parent = yield* owner(scope);
    const source = yield* caller(scope.threadId);
    if (
      parent.interactionMode === "plan" ||
      !source ||
      source.stopped ||
      source.status !== "running" ||
      source.instanceId !== scope.providerInstanceId ||
      parent.session?.activeTurnId !== source.turnId
    )
      return yield* fail("Delegation requires an active turn outside Plan mode.");
    return { parent, source };
  });
  const pendingRequest = Effect.fn("DelegatedTasks.pendingRequest")(function* (
    scope: McpInvocationScope,
    input: typeof PendingRequestInput.Type,
  ) {
    const { threadId, requestId, action, answers } = input;
    yield* owner(scope);
    if (action === "list") {
      const ids = yield* questions.list(scope.threadId, scope.providerInstanceId, threadId);
      if (!taskAccess.canAccess(scope)) return yield* fail("The parent session has changed.");
      return { requestIds: ids } satisfies typeof PendingRequestResult.Type;
    }
    if (!requestId) return yield* fail("Select a pending question.");
    const item = yield* questions.read(
      scope.threadId,
      scope.providerInstanceId,
      threadId,
      requestId,
    );
    if (!item || !taskAccess.canAccess(scope))
      return yield* fail("This question is no longer pending.");
    if (action === "read") {
      yield* questions.acknowledge([requestId]);
      return { requestId, questions: item.questions } satisfies typeof PendingRequestResult.Type;
    }
    if (!answers) return yield* fail("Provide one answer per question.");
    const matched = matchAnswers(item.questions, answers);
    if (!matched) return yield* fail("Answer each question ID exactly once.");
    const { source, parent } = yield* active(scope);
    const project = yield* query.getProjectShellById(parent.projectId);
    if (Option.isNone(project)) return yield* fail("The parent project is unavailable.");
    const { sequence } = yield* engine.dispatch(
      {
        type: "thread.user-input.respond",
        threadId,
        requestId: item.requestId,
        answers: matched,
        createdAt: DateTime.formatIso(yield* DateTime.now),
        commandId: CommandId.make("server:task-answer:" + (yield* crypto.randomUUIDv4)),
      },
      {
        taskAnswer: {
          origin: {
            parentThreadId: scope.threadId,
            providerInstanceId: scope.providerInstanceId,
            questionId: requestId,
          },
          caller: {
            ...source,
            projectRoot: project.value.workspaceRoot,
            isCurrent: () => taskAccess.canAccess(scope),
          },
        },
      },
    );
    return { sequence } satisfies typeof PendingRequestResult.Type;
  });
  const cancel = Effect.fn("DelegatedTasks.cancel")(function* (
    scope: McpInvocationScope,
    taskId: string,
  ) {
    const { source, parent } = yield* active(scope);
    const project = yield* query.getProjectShellById(parent.projectId);
    if (Option.isNone(project)) return yield* fail("The parent project is unavailable.");
    const task = yield* status(scope, taskId);
    if (taskFinished(task.status)) return task;
    yield* engine.dispatch(
      {
        ...(task.status === "queued"
          ? { type: "queued-run.cancel" as const }
          : { type: "run.interrupt" as const, reason: "Cancelled by parent task" }),
        threadId: task.childThreadId,
        runId: task.runId,
        commandId: CommandId.make("cancel-" + taskId + (task.status === "queued" ? "-queued" : "")),
      },
      {
        taskCancellation: {
          projectRoot: project.value.workspaceRoot,
          parentThreadId: scope.threadId,
          instanceId: scope.providerInstanceId,
          runId: source.runId,
          turnId: source.turnId,
          isCurrent: () => taskAccess.canAccess(scope),
        },
      },
    );
    return yield* status(scope, taskId);
  });
  const isChild = (threadId: ThreadId) =>
    sql`SELECT 1 FROM orchestration_events WHERE aggregate_kind='thread' AND stream_id=${threadId}
        AND event_type='thread.created' AND json_extract(metadata_json,'$.delegatedTask') IS NOT NULL UNION ALL SELECT 1 FROM peer_received_tasks WHERE thread_id=${threadId} LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
    );
  const discoveryParent = Effect.fn("DelegatedTasks.discoveryParent")(function* (
    scope: McpInvocationScope,
  ) {
    const parent = yield* owner(scope);
    if (yield* isChild(scope.threadId))
      return yield* fail("A delegated child cannot start another task.");
    return parent;
  });
  const capabilities = Effect.fn("DelegatedTasks.capabilities")(function* (
    scope: McpInvocationScope,
    input: typeof CapabilityInput.Type,
  ) {
    yield* discoveryParent(scope);
    const entries = yield* catalog(input.refresh === true);
    const preferences = yield* delegationModelPreferences();
    const parent = yield* owner(scope);
    const modes = allowedModes(parent.runtimeMode, parent.session!.runtimeMode);
    return {
      parentThreadId: parent.id,
      runtimeMode: modes[modes.length - 1]!,
      interactionMode: parent.interactionMode,
      ...describeProviders(entries, parent.modelSelection, modes, input.search, preferences),
      features: {
        appOwnedSubagents: true,
        delegatedFollowUps: true,
        queuedFollowUps: true,
        activeFollowUps: true,
        asyncPolling: true,
        cancellation: true,
        batchThreadCreation: false,
        threadManagement: false,
        incrementalThreadRead: false,
        scheduledTasks: false,
        maxBatchThreads: 0,
      },
    } satisfies typeof CapabilityResult.Type;
  });
  const delegationCaller = (
    scope: McpInvocationScope,
    { parent, source }: Effect.Success<ReturnType<typeof active>>,
    root: string,
  ): ProviderCaller => ({
    ...source,
    projectRoot: root,
    isCurrent: (current) =>
      taskAccess.canAccess(scope) &&
      current.projectId === parent.projectId &&
      current.worktreePath === parent.worktreePath &&
      current.branch === parent.branch &&
      current.runtimeMode === parent.runtimeMode &&
      current.session?.runtimeMode === parent.session?.runtimeMode &&
      modelSelectionsEqual(current.modelSelection, parent.modelSelection),
  });

  // A live instruction belongs to the existing task. Resolve its receipt
  // before choosing a new target, even if the original attempt has ended.
  // An unread steer can subsequently become its own queued task.
  const sendReceipt = Effect.fn("DelegatedTasks.sendReceipt")(function* (
    scope: McpInvocationScope,
    commandId: string,
    fingerprint: string,
  ) {
    const [row] = yield* sql<{
      taskId: string;
      messageId: MessageId;
      fingerprint: string;
      delivery: (typeof ThreadSendResult.Type)["delivery"];
      read: number | null;
      failed: number;
    }>`SELECT launch.command_id AS taskId,
       json_extract(e.payload_json,'$.messageId') AS messageId,
       json_extract(e.metadata_json,'$.delegatedTask.fingerprint') AS fingerprint,
       CASE WHEN e.event_type='thread.turn-start-requested' THEN
         CASE WHEN json_extract(e.payload_json,'$.queueAfterActive') THEN 'queued' ELSE 'started' END
         WHEN json_extract(e.payload_json,'$.restart') IS NOT NULL THEN 'restarted' ELSE 'steered' END AS delivery,
       json_extract(outbox.payload_json,'$.read') AS read,
       outbox.status='failed' AS failed
     FROM orchestration_events e
     JOIN orchestration_events launch ON launch.stream_id=e.stream_id
       AND launch.event_type='thread.turn-start-requested'
       AND launch.event_id=CASE WHEN e.event_type='thread.turn-start-requested' THEN e.event_id
         ELSE COALESCE(json_extract(e.payload_json,'$.steerTargetRunId'),json_extract(e.payload_json,'$.restart.targetRunId')) END
     LEFT JOIN orchestration_v2_effect_outbox outbox ON outbox.effect_id=e.event_id
     WHERE e.command_id=${commandId} AND e.event_type IN ('thread.turn-start-requested','thread.message-sent')
       AND json_extract(e.metadata_json,'$.delegatedTask.parentThreadId')=${scope.threadId}
       AND json_extract(e.metadata_json,'$.delegatedTask.providerInstanceId')=${scope.providerInstanceId}
     ORDER BY e.sequence DESC LIMIT 1`;
    if (!row) return;
    if (row.fingerprint !== fingerprint)
      return yield* fail("This request ID already belongs to a different message.");
    const task = yield* lookup(scope, row.taskId);
    if (!task || !taskAccess.canAccess(scope)) return yield* fail("The follow-up is unavailable.");
    if (row.failed && (row.delivery === "steered" || row.delivery === "restarted"))
      return yield* fail(
        "The provider could not deliver the instruction. Check the child before sending again.",
      );
    return {
      ...task.result,
      messageId: row.messageId,
      delivery: row.delivery,
      ...(row.delivery === "steered" ? { read: row.read === 1 } : {}),
    };
  });

  const send = Effect.fn("DelegatedTasks.send")(function* (
    scope: McpInvocationScope,
    input: typeof ThreadSendInput.Type,
  ) {
    const current = yield* active(scope);
    const { parent, source } = current;
    const request = input.clientRequestId ?? (yield* crypto.randomUUIDv4);
    const key = yield* digest([
      scope.environmentId,
      scope.threadId,
      scope.providerInstanceId,
      "thread-send",
      request,
    ]);
    const taskId = "delegate-" + key;
    const fingerprint = yield* digest([
      input.threadId,
      input.message,
      input.mode ?? "auto",
      ...(input.freshContext ? [true] : []),
    ]);
    // Check the receipt after reading the child. A simultaneous retry
    // may already have changed its latest run to the one we requested.
    const plan = yield* planFollowUp(sql, input, (running) =>
      followUpSource(sql, input.threadId, parent.id, scope.providerInstanceId, running),
    );
    const previous = yield* sendReceipt(scope, taskId, fingerprint);
    if (previous) return previous;
    if (!plan || (yield* isChild(parent.id)))
      return yield* fail("Send only to a child whose last task belongs to this thread.");
    const { origin, active: attempt, delivery } = plan;
    const target = attempt ?? origin;
    if (delivery === "restarted" && !attempt?.turnId)
      return yield* fail(
        "No active child turn can receive the instruction. Use queue for a separate turn.",
      );
    if (!origin.busy && origin.unread)
      return yield* fail("Read the previous result with task_status before sending a follow-up.");
    const project = yield* query.getProjectShellById(parent.projectId);
    if (Option.isNone(project)) return yield* fail("The parent project is unavailable.");
    yield* engine
      .dispatch(
        {
          type: "message.dispatch",
          threadId: input.threadId,
          commandId: CommandId.make(taskId),
          messageId: MessageId.make("instruction-" + key),
          text: input.message,
          createdBy: "agent",
          creationSource: "delegation",
          attachments: [],
          ...(input.freshContext ? { freshContext: true } : {}),
          dispatchMode: followUpDispatch(delivery, target.runId),
        },
        {
          delegation: {
            followUpTo: origin.runId,
            ...(attempt?.turnId ? { followUpTurn: attempt.turnId } : {}),
            origin: {
              parentThreadId: parent.id,
              parentRunId: source.runId,
              providerInstanceId: scope.providerInstanceId,
              role: target.role,
              notifyAfter: 0,
              fingerprint,
            },
            caller: delegationCaller(scope, current, project.value.workspaceRoot),
          },
        },
      )
      .pipe(
        // A concurrent retry may still target a turn that finished before
        // dispatch. Only the scoped receipt and fingerprint below can accept it.
        Effect.catchTag("OrchestrationCommandIdConflictError", () => Effect.void),
        Effect.catchTag("OrchestrationCommandInvariantError", () =>
          fail("The child is busy, unavailable or outside the parent’s permissions."),
        ),
      );
    const accepted = yield* sendReceipt(scope, taskId, fingerprint);
    if (!accepted) return yield* fail("The follow-up is unavailable.");
    return accepted;
  });

  const delegate = Effect.fn("DelegatedTasks.delegate")(function* (
    scope: McpInvocationScope,
    input: typeof DelegateInput.Type,
  ) {
    if (input.target?.environmentId || input.target?.projectId)
      return yield* fail("Select a linked environment for a remote task.");
    const { parent, source } = yield* active(scope);
    const request = input.clientRequestId ?? (yield* crypto.randomUUIDv4);
    const key = yield* digest([
      scope.environmentId,
      scope.threadId,
      scope.providerInstanceId,
      request,
    ]);
    const taskId = "delegate-" + key;
    const overrides = requestedOptions(input.target);
    // Keep the original fingerprint for accepted pre-discovery requests.
    const fingerprint = yield* digest([
      input.task,
      input.title,
      input.role ?? "general",
      input.isolation ?? "shared",
      input.runtimeMode ?? "inherit",
      input.interactionMode ?? "inherit",
      input.target?.providerInstanceId,
      input.target?.model,
      ...(input.target?.driverKind || overrides
        ? [
            input.target?.driverKind,
            overrides
              ?.map(({ id, value }) => [id, value] as const)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          ]
        : []),
    ]);
    const waitMs = Math.max(0, Math.min(45000, Math.floor(input.timeoutMs ?? 45000)));
    const previous = yield* lookup(scope, taskId);
    if (!previous) {
      if (yield* isChild(scope.threadId))
        return yield* fail("A delegated child cannot start another task.");
      const project = yield* query.getProjectShellById(parent.projectId);
      if (Option.isNone(project)) return yield* fail("The parent project is unavailable.");
      const root = project.value.workspaceRoot;
      const modes = allowedModes(parent.runtimeMode, parent.session!.runtimeMode);
      const runtimeMode =
        input.runtimeMode && input.runtimeMode !== "inherit"
          ? input.runtimeMode
          : modes[modes.length - 1]!;
      if (!modes.includes(runtimeMode))
        return yield* fail("The child cannot receive more access than its parent.");
      const target = input.target;
      const candidates = yield* catalog(false, {
        ...target,
        ...(!target?.driverKind && !target?.providerInstanceId
          ? { providerInstanceId: parent.modelSelection.instanceId }
          : {}),
      });
      const preferences =
        !target?.model && (target?.driverKind || target?.providerInstanceId)
          ? yield* delegationModelPreferences()
          : undefined;
      const inheritsModel =
        (!target?.providerInstanceId ||
          target.providerInstanceId === parent.modelSelection.instanceId) &&
        !target?.driverKind &&
        (!target?.model || target.model === parent.modelSelection.model);
      const defaults = inheritsModel
        ? undefined
        : yield* settings.getSettings.pipe(
            Effect.mapError(
              () => new DelegatedTaskError({ message: "Could not read the default model." }),
            ),
          );
      const modelSelection = resolveChildSelection(
        candidates,
        parent.modelSelection,
        target,
        preferences,
        [project.value.defaultModelSelection, defaults?.defaultModelSelection ?? null],
      );
      if (typeof modelSelection === "string") return yield* fail(modelSelection);
      let workspaceStrategy: ThreadLaunchWorkspaceStrategy;
      if (input.isolation === "worktree") {
        const prepared = yield* taskWorktree(spawner, parent.worktreePath ?? root, key);
        if (!prepared) return yield* fail("No committed Git revision is available.");
        workspaceStrategy = prepared;
      } else if (parent.worktreePath) {
        if (!parent.branch) return yield* fail("A shared checkout requires a branch.");
        workspaceStrategy = {
          type: "existing_worktree",
          branch: parent.branch,
          worktreePath: parent.worktreePath,
        };
      } else
        workspaceStrategy = { type: "root", ...(parent.branch ? { branch: parent.branch } : {}) };
      const threadId = ThreadId.make("task-" + key);
      yield* engine.dispatch(
        {
          type: "message.dispatch",
          commandId: CommandId.make(taskId),
          threadId,
          messageId: MessageId.make("instruction-" + key),
          text: input.task,
          createdBy: "agent",
          creationSource: "delegation",
          attachments: [],
          dispatchMode: {
            type: "defer_start",
            workspaceStrategy,
            runSetupScript: false,
            createThread: {
              title: input.title ?? input.task.slice(0, 80).trim(),
              projectId: parent.projectId,
              modelSelection,
              runtimeMode,
              interactionMode: input.interactionMode === "plan" ? "plan" : "default",
              createdAt: DateTime.formatIso(yield* DateTime.now),
            },
          },
        },
        {
          delegation: {
            origin: {
              notifyAfter:
                input.mode === "wait" ? (yield* Clock.currentTimeMillis) + waitMs + 1000 : 0,
              parentThreadId: parent.id,
              parentRunId: source.runId,
              providerInstanceId: scope.providerInstanceId,
              fingerprint,
              role: input.role ?? "general",
            },
            caller: delegationCaller(scope, { parent, source }, root),
          },
        },
      );
    }
    const accepted = previous ?? (yield* lookup(scope, taskId));
    if (!accepted || !taskAccess.canAccess(scope))
      return yield* fail("The delegated task is unavailable.");
    if (accepted.fingerprint !== fingerprint)
      return yield* fail("This request ID already belongs to a different task.");
    if (input.mode !== "wait") return accepted.result;
    const deadline = (yield* Clock.currentTimeMillis) + waitMs;
    // A wait owns delivery while the tool call is alive. Expiry also covers
    // a server crash, where no finalizer can release the notification.
    return yield* Effect.gen(function* () {
      let result = accepted.result;
      if (result.workState === "result_available") yield* acknowledge(taskId);
      else if (previous)
        yield* sql`UPDATE orchestration_v2_pending_task_notices
        SET deliver_after=${deadline + 1000} WHERE task_id=${taskId}`;
      if (result.pendingQuestionRequestIds)
        yield* questions.acknowledge(result.pendingQuestionRequestIds, true);
      while (result.workState === "working") {
        const remaining = deadline - (yield* Clock.currentTimeMillis);
        if (remaining <= 0) return { ...result, waitTimedOut: true };
        yield* Effect.sleep(Math.min(500, remaining));
        result = yield* status(scope, taskId, true);
      }
      return result;
    }).pipe(
      Effect.ensuring(
        sql`UPDATE orchestration_v2_pending_task_notices SET deliver_after=0 WHERE task_id=${taskId}`.pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not release the delegated task notification", { error }),
          ),
        ),
      ),
    );
  });
  const remoteParent = Effect.fn("DelegatedTasks.remoteParent")(function* (
    scope: McpInvocationScope,
  ) {
    yield* discoveryParent(scope);
    return yield* active(scope);
  });
  return {
    delegate,
    send,
    cancel,
    status,
    pendingRequest,
    capabilities,
    discoveryParent,
    remoteParent,
  };
});
