import {
  type ContextHandoffId,
  type OrchestrationV2Handoff,
  type ProviderInstanceId,
  type ModelSelection,
  MessageId,
  type ProviderInteractionMode,
  type OrchestrationEvent,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  type ThreadId,
  type TurnId,
  RunId,
  RunAttemptId,
  NodeId,
  ProviderThreadId,
  type RuntimeMode,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { toPersistenceDecodeError } from "../persistence/Errors.ts";
import { delegatedWakeSource } from "./WakeOrigins.ts";
import { makeCheckpointProjection } from "./CheckpointProjection.ts";
import { runIdForTurn, type TurnStart } from "./QueuedRunOrder.ts";

export interface ThreadControlState {
  readonly hasMaintenanceTurn: boolean;
  readonly hasOpenRequest: boolean;
  readonly hasActiveRun: boolean;
  readonly hasWaitingRun: boolean;
  /** Older threads without run records still use the adoption grace period. */
  readonly hasQueuedRun: boolean | undefined;
}

const runJson = Schema.fromJsonString(OrchestrationV2Run);
const attemptJson = Schema.fromJsonString(OrchestrationV2RunAttempt);
const encodeRun = Schema.encodeEffect(runJson);
const decodeRun = Schema.decodeUnknownEffect(runJson);
const encodeAttempt = Schema.encodeEffect(attemptJson);
const decodeAttempt = Schema.decodeUnknownEffect(attemptJson);
const invalidRun = toPersistenceDecodeError("RunProjection");
type Row = { payload_json: string };

// Cancelling the last queued message should only probe open runs.
export const latestPendingStartQuery = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) => sql<Row>`SELECT r.payload_json FROM orchestration_v2_projection_runs r
      INDEXED BY orchestration_v2_projection_runs_thread_status_idx
      WHERE r.thread_id=${threadId} AND r.status IN ('queued','preparing','starting','running')
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox e
        WHERE e.effect_id=r.run_id AND e.effect_type='provider-turn.wait')
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts a
        JOIN projection_turns t ON t.thread_id=a.thread_id AND t.turn_id=a.provider_turn_id
        WHERE a.run_id=r.run_id AND a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId'))
      ORDER BY r.ordinal DESC LIMIT 1`;

// Resolve the provider turn and its owning run in one read. A superseded
// attempt must not supply the parent of a task after reconnect.
export const readActiveRun = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{
    runId: RunId;
    turnId: TurnId;
  }>`SELECT r.run_id AS runId,a.provider_turn_id AS turnId FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
        AND a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
      JOIN projection_thread_sessions s ON s.thread_id=r.thread_id
      WHERE r.thread_id=${threadId} AND r.status='running'
        AND a.status='running'
        AND s.active_turn_id=a.provider_turn_id AND s.status='running'
        AND (s.provider_instance_id IS NULL OR s.provider_instance_id=a.provider_instance_id)
      ORDER BY r.ordinal DESC LIMIT 1`.pipe(Effect.map((rows) => rows[0]));

// All writes share the event or effect transaction. The committed start event
// identifies the run even when a client retries with the same command id.
export const makeRunProjection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const checkpointsForPage = yield* makeCheckpointProjection;

  const getById = Effect.fn("RunProjection.getById")(function* (runId: RunId) {
    const [row] =
      yield* sql<Row>`SELECT payload_json FROM orchestration_v2_projection_runs WHERE run_id=${runId}`;
    return row ? yield* decodeRun(row.payload_json).pipe(Effect.mapError(invalidRun)) : undefined;
  });

  const get = (event: TurnStart) => getById(runIdForTurn(event));

  // EventSink checks outbox ownership in the same transaction. Never move a
  // queued run to a new provider, which would bypass the handoff policy.
  const editWaitingModel = Effect.fn("RunProjection.editWaitingModel")(function* (
    threadId: ThreadId,
    runId: RunId,
    modelSelection: ModelSelection,
  ) {
    const run = yield* getById(runId);
    if (
      !run ||
      run.status !== "queued" ||
      run.threadId !== threadId ||
      run.providerInstanceId !== modelSelection.instanceId
    )
      return false;
    const payload = yield* encodeRun({ ...run, modelSelection }).pipe(Effect.mapError(invalidRun));
    yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json=${payload}
      WHERE run_id=${runId} AND thread_id=${threadId} AND status='queued'`;
    return true;
  });

  const insertRun = Effect.fn("RunProjection.insertRun")(function* (
    input: Pick<
      OrchestrationV2Run,
      | "id"
      | "threadId"
      | "modelSelection"
      | "userMessageId"
      | "requestedAt"
      | "status"
      | "backgroundWake"
      | "manualContinuationOfRunId"
      | "freshContext"
      | "queueHeld"
      | "steerWhenReadyRunId"
      | "workspacePreparation"
      | "sourcePlanRef"
    >,
  ) {
    const { threadId, requestedAt: createdAt } = input;
    const [last] = yield* sql<{
      ordinal: number;
    }>`SELECT ordinal FROM orchestration_v2_projection_runs
      WHERE thread_id=${threadId} ORDER BY ordinal DESC LIMIT 1`;
    const run: OrchestrationV2Run = {
      ...input,
      ordinal: (last?.ordinal ?? 0) + 1,
      providerInstanceId: input.modelSelection.instanceId,
      providerThreadId: null,
      rootNodeId: null,
      activeAttemptId: null,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const encoded = yield* encodeRun(run).pipe(Effect.mapError(invalidRun));
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
      VALUES (${run.id},${threadId},${run.ordinal},${run.providerInstanceId},${run.providerInstanceId},${run.status},${createdAt},${encoded})`;
    return run;
  });

  const enqueue = Effect.fn("RunProjection.enqueue")(function* (
    event: TurnStart,
    fallback: ModelSelection,
    owner?: ProviderInstanceId,
  ) {
    const { threadId, messageId, sourceProposedPlan, createdAt } = event.payload;
    let modelSelection = event.payload.modelSelection ?? fallback;
    // A first turn may select a different instance from the thread default.
    // Subsequent implicit sends must stay on the instance that owns the session.
    if (!event.payload.modelSelection && owner && owner !== fallback.instanceId) {
      const [previous] = yield* sql<Row>`SELECT payload_json FROM orchestration_v2_projection_runs
        WHERE thread_id=${threadId} AND provider_instance_id=${owner}
          AND status IN ('starting','running','completed','interrupted')
        ORDER BY ordinal DESC LIMIT 1`;
      if (previous)
        modelSelection = (yield* decodeRun(previous.payload_json).pipe(Effect.mapError(invalidRun)))
          .modelSelection;
    }
    // A follow-up sent to a paused queue must not bypass older messages.
    const inheritsHold =
      event.payload.queueAfterActive &&
      (yield* sql`
      SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}
        AND status='queued' AND json_extract(payload_json,'$.queueHeld')=1 LIMIT 1`).length > 0;
    return yield* insertRun({
      ...(event.payload.manualContinuationOfRunId
        ? { manualContinuationOfRunId: event.payload.manualContinuationOfRunId }
        : {}),
      ...(event.payload.freshContext ? { freshContext: true } : {}),
      id: runIdForTurn(event),
      threadId,
      modelSelection,
      userMessageId: messageId,
      ...(inheritsHold ? { queueHeld: true } : {}),
      ...(event.payload.steerWhenReadyRunId && !inheritsHold
        ? { steerWhenReadyRunId: event.payload.steerWhenReadyRunId }
        : {}),
      status: event.payload.deferredLaunch ? "preparing" : "queued",
      ...(event.payload.deferredLaunch
        ? { workspacePreparation: event.payload.deferredLaunch.workspaceStrategy }
        : {}),
      requestedAt: createdAt,
      ...(sourceProposedPlan ? { sourcePlanRef: sourceProposedPlan } : {}),
    });
  });

  // Called in the same transaction as the terminal session update and
  // replacement start. A late terminal for the old turn cannot settle it.
  const supersede = Effect.fn("RunProjection.supersede")(function* (
    run: OrchestrationV2Run,
    messageId: MessageId,
    modelSelection: ModelSelection,
    at: string,
  ) {
    const { sourcePlanRef: _, ...previous } = run;
    const payload = yield* encodeRun({
      ...previous,
      status: "queued",
      userMessageId: messageId,
      modelSelection,
      providerInstanceId: modelSelection.instanceId,
      providerThreadId: null,
      contextHandoffId:
        modelSelection.instanceId === run.providerInstanceId ? run.contextHandoffId : null,
      activeAttemptId: null,
      rootNodeId: null,
      checkpointId: null,
      completedAt: null,
    }).pipe(Effect.mapError(invalidRun));
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET status='superseded',
      payload_json=json_set(payload_json,'$.status','superseded','$.completedAt',${at})
      WHERE run_id=${run.id} AND attempt_id=${run.activeAttemptId} AND status IN ('running','interrupted')`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='queued',provider=${modelSelection.instanceId},provider_instance_id=${modelSelection.instanceId},provider_thread_id=NULL,payload_json=${payload}
      WHERE run_id=${run.id} AND status='running'`;
  });

  const start = Effect.fn("RunProjection.start")(function* (
    event: TurnStart,
    selection: ModelSelection,
    runtimeMode: RuntimeMode,
    now: string,
    nativeThreadId: string | undefined,
    handoffId?: ContextHandoffId,
    handoff?: OrchestrationV2Handoff,
  ) {
    // A pending effect can predate migration 051. Give it an identity only
    // when the original durable claim succeeds.
    const run = (yield* get(event)) ?? (yield* enqueue(event, selection));
    yield* startAttempt(
      run,
      event.payload.restartAttemptOrdinal ?? 1,
      event.payload.interactionMode,
      runtimeMode,
      now,
      nativeThreadId,
      handoffId,
      event.payload.recoveredAnswer,
      handoff,
    );
  });

  const startAttempt = Effect.fn("RunProjection.startAttempt")(function* (
    run: OrchestrationV2Run,
    ordinal: number,
    interactionMode: ProviderInteractionMode,
    runtimeMode: RuntimeMode,
    now: string,
    nativeThreadId: string | undefined,
    handoffId?: ContextHandoffId,
    recoveredAnswer = false,
    handoff?: OrchestrationV2Handoff,
  ) {
    const { threadId, providerInstanceId } = run;
    // The existing adapters own one logical session per instance and thread.
    // This key never substitutes for a provider's native resume cursor.
    const providerThreadId = ProviderThreadId.make(
      `session:${providerInstanceId.length}:${providerInstanceId}:${threadId}`,
    );
    const attempt: OrchestrationV2RunAttempt = {
      model: run.modelSelection.model,
      ...(handoff ? { handoff } : {}),
      id: RunAttemptId.make(`${run.id}:${ordinal}`),
      runId: run.id,
      attemptOrdinal: ordinal,
      userMessageId: run.userMessageId,
      rootNodeId: NodeId.make(ordinal === 1 ? `${run.id}:root` : `${run.id}:root:${ordinal}`),
      providerInstanceId,
      providerThreadId,
      providerTurnId: null,
      ...(nativeThreadId === undefined ? {} : { nativeThreadId }),
      reason: recoveredAnswer
        ? "provider_recovery"
        : ordinal === 1
          ? "initial"
          : "steering_restart",
      status: "pending",
      startedAt: now,
      completedAt: null,
      startedModes: { runtimeMode, interactionMode },
    };
    const encodedAttempt = yield* encodeAttempt(attempt).pipe(Effect.mapError(invalidRun));
    const { steerWhenReadyRunId: _, ...starting } = run;
    const encodedRun = yield* encodeRun({
      ...starting,
      contextHandoffId: handoffId ?? run.contextHandoffId,
      providerThreadId,
      rootNodeId: attempt.rootNodeId,
      activeAttemptId: attempt.id,
      status: "starting",
      startedAt: run.startedAt ?? now,
    }).pipe(Effect.mapError(invalidRun));
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
      (attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_instance_id,provider_thread_id,status,payload_json)
      VALUES (${attempt.id},${threadId},${run.id},${ordinal},${attempt.rootNodeId},${providerInstanceId},${providerInstanceId},${providerThreadId},'pending',${encodedAttempt})`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='starting',provider_thread_id=${providerThreadId},payload_json=${encodedRun}
      WHERE run_id=${run.id}`;
  });

  const settle = Effect.fn("RunProjection.settle")(function* (
    id: string,
    status: "completed" | "interrupted" | "failed" | "cancelled" | "rolled_back",
    at: string,
  ) {
    const attemptStatus = status === "rolled_back" ? "cancelled" : status;
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET status=${attemptStatus},
      payload_json=json_set(payload_json,'$.status',${attemptStatus},'$.completedAt',${at})
      WHERE run_id=${id} AND status IN ('running','pending')`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status=${status},completed_at=${at},
      payload_json=json_set(payload_json,'$.status',${status},'$.activeAttemptId',NULL,'$.completedAt',${at})
      WHERE run_id=${id} AND (status IN ('queued','preparing','starting','running') OR ${status}='rolled_back')`;
  });

  // Completion can reach the event sink before sendTurn returns. Reconcile
  // from both paths by turn identity, never by the most recent user message.
  const reconcile = Effect.fn("RunProjection.reconcile")(function* (
    threadId: ThreadId,
    at: string,
  ) {
    const turns = yield* sql<{
      run_id: string;
      state: "completed" | "error" | "interrupted";
      completed_at: string | null;
    }>`
      SELECT a.run_id,t.state,t.completed_at FROM orchestration_v2_projection_run_attempts a
      JOIN projection_turns t ON t.thread_id=a.thread_id AND t.turn_id=a.provider_turn_id
      WHERE a.thread_id=${threadId} AND a.status='running' AND t.state IN ('completed','error','interrupted')`;
    for (const turn of turns)
      yield* settle(
        turn.run_id,
        turn.state === "error" ? "failed" : turn.state,
        turn.completed_at ?? at,
      );
  });

  const acknowledge = Effect.fn("RunProjection.acknowledge")(function* (
    threadId: ThreadId,
    runId: RunId,
    turnId: TurnId,
    at: string,
  ) {
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET status='running',provider_turn_id=${turnId},
      payload_json=json_set(payload_json,'$.status','running','$.providerTurnId',${turnId})
      WHERE run_id=${runId} AND status='pending'`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='running',
      payload_json=json_set(payload_json,'$.status','running')
      WHERE run_id=${runId} AND status='starting'`;
    yield* reconcile(threadId, at);
  });

  // A provider notification is the input to this run. Use its own ID for
  // history without inserting a user-authored message into the transcript.
  const startWake = Effect.fn("RunProjection.startWake")(function* (
    event: Extract<OrchestrationEvent, { type: "thread.session-set" }>,
    fallback: ModelSelection,
    interactionMode: ProviderInteractionMode,
  ) {
    const { session, backgroundWake: wake, threadId } = event.payload;
    if (!wake || !session.activeTurnId) return;
    const instanceId = session.providerInstanceId ?? fallback.instanceId;
    const now = session.updatedAt;
    const delegatedFromRunId = yield* delegatedWakeSource(
      sql,
      threadId,
      event.eventId,
      instanceId,
      now,
      wake.taskIds.length,
    );
    const run = yield* insertRun({
      id: RunId.make(event.eventId),
      threadId,
      requestedAt: now,
      userMessageId: MessageId.make("notification:" + event.eventId),
      modelSelection: wake.model
        ? { instanceId, model: wake.model, ...(wake.options ? { options: wake.options } : {}) }
        : { ...fallback, instanceId },
      status: "queued",
      backgroundWake: {
        eventSequence: event.sequence,
        taskIds: wake.taskIds,
        ...(delegatedFromRunId ? { delegatedFromRunId } : {}),
      },
    });
    yield* startAttempt(run, 1, interactionMode, session.runtimeMode, now, wake.nativeThreadId);
    yield* acknowledge(threadId, run.id, session.activeTurnId, now);
  });

  const project = Effect.fn("RunProjection.project")(function* (event: OrchestrationEvent) {
    switch (event.type) {
      case "thread.created":
      case "thread.deleted":
        yield* sql`DELETE FROM orchestration_v2_projection_run_attempts WHERE thread_id=${event.payload.threadId}`;
        yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id=${event.payload.threadId}`;
        break;
      case "thread.session-set":
        yield* reconcile(event.payload.threadId, event.payload.session.updatedAt);
        break;
      case "thread.reverted": {
        const removed = yield* sql<{
          run_id: string;
        }>`SELECT run_id FROM orchestration_v2_projection_runs r
          WHERE thread_id=${event.payload.threadId} AND status!='rolled_back'
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_run_attempts a
              JOIN projection_turns t ON t.thread_id=a.thread_id AND t.turn_id=a.provider_turn_id
              WHERE json_type(r.payload_json,'$.backgroundWake')='object'
                AND a.run_id=r.run_id AND a.thread_id=r.thread_id AND a.status!='superseded')
            AND NOT EXISTS (
            SELECT 1 FROM projection_thread_messages m WHERE m.thread_id=r.thread_id
              AND m.message_id=json_extract(r.payload_json,'$.userMessageId'))`;
        for (const row of removed) yield* settle(row.run_id, "rolled_back", event.occurredAt);
        break;
      }
    }
  });

  // A run can complete between command acceptance and delivery to the adapter.
  // Resolve its live attempt and session together at both boundaries.
  const activeRunId = Effect.fn("RunProjection.activeRunId")(function* (
    threadId: ThreadId,
    turnId: TurnId | undefined,
  ) {
    if (turnId === undefined) return undefined;
    const row = yield* readActiveRun(sql, threadId);
    return row?.turnId === turnId ? row.runId : undefined;
  });

  // Web and mobile Stop can arrive before the provider assigns a turn ID.
  // Match the first released start, never a waiting message or an offered turn.
  const pendingPrompt = Effect.fn("RunProjection.pendingPrompt")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      run_id: string;
    }>`SELECT r.run_id FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id AND e.thread_id=r.thread_id
      JOIN projection_thread_sessions s ON s.thread_id=r.thread_id
      WHERE r.thread_id=${threadId} AND s.status='starting' AND s.active_turn_id IS NULL
        AND e.effect_type='provider-turn.start' AND e.status='pending' AND r.status IN ('queued','preparing')
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs active
          WHERE active.thread_id=r.thread_id AND active.status IN ('starting','running'))
      ORDER BY e.event_sequence LIMIT 1`;
    return row ? RunId.make(row.run_id) : undefined;
  });

  const latestPendingStart = Effect.fn("RunProjection.latestPendingStart")(function* (
    threadId: ThreadId,
  ) {
    const [row] = yield* latestPendingStartQuery(sql, threadId);
    if (!row) return undefined;
    const run = yield* decodeRun(row.payload_json).pipe(Effect.mapError(invalidRun));
    return {
      messageId: run.userMessageId,
      requestedAt: run.requestedAt,
      ...(run.sourcePlanRef ? { sourceProposedPlan: run.sourcePlanRef } : {}),
    };
  });

  const hasAssignedTurn = (threadId: ThreadId) =>
    sql`SELECT 1 FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id
      WHERE r.thread_id=${threadId} AND r.status IN ('queued','preparing','starting','running')
        AND e.effect_type='provider-turn.start' LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
    );

  const history = Effect.fn("RunProjection.history")(function* (
    threadId: ThreadId,
    afterOrdinal = 0,
  ) {
    const page = yield* sql<
      Row & { ordinal: number }
    >`SELECT ordinal,payload_json FROM orchestration_v2_projection_runs
      WHERE thread_id=${threadId} AND ordinal>${afterOrdinal} ORDER BY ordinal LIMIT 101`;
    const rows = page.slice(0, 100);
    const throughOrdinal = rows.at(-1)?.ordinal ?? afterOrdinal;
    const attempts = yield* sql<Row>`SELECT a.payload_json FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
      WHERE r.thread_id=${threadId} AND r.ordinal>${afterOrdinal} AND r.ordinal<=${throughOrdinal}
      ORDER BY r.ordinal,a.attempt_ordinal`;
    const runs = yield* Effect.forEach(rows, (row) => decodeRun(row.payload_json)).pipe(
      Effect.mapError(invalidRun),
    );
    const { checkpoints, checkpointScopes } = yield* checkpointsForPage(
      threadId,
      afterOrdinal,
      throughOrdinal,
    );
    const checkpointIds = new Map(
      checkpoints
        .filter((checkpoint) => checkpoint.scopeId === `thread:${threadId}`)
        .map((checkpoint) => [checkpoint.nodeId, checkpoint.id]),
    );
    return {
      nextAfterOrdinal: page.length > 100 ? (rows.at(-1)?.ordinal ?? null) : null,
      runs: runs.map((run) => ({
        ...run,
        checkpointId: run.rootNodeId ? (checkpointIds.get(run.rootNodeId) ?? null) : null,
      })),
      checkpoints,
      checkpointScopes,
      attempts: yield* Effect.forEach(attempts, (row) => decodeAttempt(row.payload_json)).pipe(
        Effect.mapError(invalidRun),
      ),
    };
  });
  // One summary row and indexed existence checks. The in-memory command
  // model deliberately omits message and activity histories on startup.
  const threadControl = Effect.fn("RunProjection.threadControl")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      maintenance: number;
      pending: number;
      active: number;
      queued: number;
      waiting: number;
      tracked: number;
    }>`
      SELECT pending_approval_count + pending_user_input_count AS pending,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_runs r
          JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
          JOIN projection_thread_sessions s ON s.thread_id=r.thread_id AND s.active_turn_id=a.provider_turn_id
          JOIN projection_thread_messages m ON m.thread_id=r.thread_id AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
          WHERE r.thread_id=${threadId} AND r.status='running' AND a.status='running'
            AND lower(trim(m.text,char(9)||char(10)||char(13)||char(32))) IN ('/compact','/logout') AND coalesce(json_array_length(m.attachments_json),0)=0) AS maintenance,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id=${threadId} AND status IN ('preparing','starting','running')) AS active,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id=${threadId} AND status='queued') AS queued,
        EXISTS(SELECT 1 FROM orchestration_v2_effect_outbox
          WHERE thread_id=${threadId} AND status='pending' AND effect_type='provider-turn.wait') AS waiting,
        EXISTS(SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id=${threadId}) AS tracked
      FROM projection_threads WHERE thread_id=${threadId}`;
    if (!row) return undefined;
    return {
      hasMaintenanceTurn: row.maintenance === 1,
      hasOpenRequest: row.pending > 0,
      hasActiveRun: row.active === 1,
      hasWaitingRun: row.waiting === 1,
      hasQueuedRun: row.tracked === 1 ? row.queued === 1 : undefined,
    } satisfies ThreadControlState;
  });
  return {
    threadControl,
    get,
    getById,
    editWaitingModel,
    enqueue,
    startWake,
    supersede,
    start,
    settle,
    acknowledge,
    activeRunId,
    hasAssignedTurn,
    pendingPrompt,
    latestPendingStart,
    project,
    history: (threadId: ThreadId, afterOrdinal?: number) =>
      sql.withTransaction(history(threadId, afterOrdinal)),
  };
});
