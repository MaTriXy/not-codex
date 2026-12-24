import { hasOpenQuestion } from "./DelegatedQuestions.ts";
import { makeActiveRestart } from "./ActiveRestart.ts";
import { makeActiveSteering } from "./ActiveSteering.ts";
import { describeHandoff } from "./HandoffDisplay.ts";
import { makeContextHandoffs } from "./ContextHandoff.ts";
import { retireDeletedProviderWork } from "./DeletedProviderWork.ts";
import { makeMergeBacks } from "./MergeBack.ts";
import { makePreparedRuns } from "./PreparedRun.ts";
import { makeRunProjection } from "./RunProjection.ts";
import { ThreadLaunchWorkspaceStrategy } from "@notcodex/contracts";
import type {
  ContextHandoffId,
  MessageId,
  OrchestrationV2QueuedRunCancel,
  OrchestrationV2RunInterrupt,
  OrchestrationEvent,
  OrchestrationCommand,
  ModelSelection,
  RuntimeMode,
  TurnId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { makeQueuedRunOrder, runIdForTurn, type TurnStart } from "./QueuedRunOrder.ts";
export type { TurnStart } from "./QueuedRunOrder.ts";

const encodeStrategy = Schema.encodeSync(Schema.fromJsonString(ThreadLaunchWorkspaceStrategy));

export class ContextHandoffChanged extends Schema.TaggedErrorClass<ContextHandoffChanged>()(
  "ContextHandoffChanged",
  {},
) {
  override get message() {
    return "The provider handoff changed before delivery. Refresh the thread before sending.";
  }
}

export class TurnWorkspaceChanged extends Schema.TaggedErrorClass<TurnWorkspaceChanged>()(
  "TurnWorkspaceChanged",
  {},
) {
  override get message() {
    return "The workspace changed while this message was waiting. Check the current checkout and retry the message.";
  }
}

// Use the committed event as the effect payload. This keeps credentials, messages
// and attachment bodies out of the queue and preserves the original provider choice.
export const makeEffectOutbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* makeRunProjection;
  const steering = yield* makeActiveSteering(runs);
  const restart = yield* makeActiveRestart(runs);
  const preparations = yield* makePreparedRuns;
  const handoffs = yield* makeContextHandoffs;
  const mergeBacks = yield* makeMergeBacks(handoffs);
  const { nextWaiting, reorderWaiting, setQueueHeld } = yield* makeQueuedRunOrder;
  // Resolve from the projections inside the same transaction as the event or
  // claim. A queued worktree message must never fall back to the project root.
  const currentWorkspace = (
    event: TurnStart | Extract<OrchestrationEvent, { type: "thread.session-set" }>,
  ) => sql`(
    SELECT COALESCE(t.worktree_path,p.workspace_root)
    FROM projection_threads t JOIN projection_projects p ON t.project_id=p.project_id
    WHERE t.thread_id=${event.payload.threadId} AND t.deleted_at IS NULL AND p.deleted_at IS NULL
  )`;
  const validateWorkspace = Effect.fn("EffectOutbox.validateWorkspace")(function* (
    event: TurnStart,
    openedWorkspace?: string,
  ) {
    const [row] = yield* sql<{
      requested: string | null;
      current: string | null;
      legacy: number;
      preparationMatches: number;
    }>`
      SELECT json_extract(payload_json,'$.workspace') AS requested, ${currentWorkspace(event)} AS current,
        json_type(payload_json,'$.workspace') IS NULL AS legacy,
        CASE WHEN json_type(payload_json,'$.branch') IS NULL THEN 1 ELSE EXISTS(
          SELECT 1 FROM projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
          WHERE t.thread_id=e.thread_id AND t.branch IS json_extract(e.payload_json,'$.branch')
          AND p.workspace_root=json_extract(e.payload_json,'$.projectRoot')
        ) END AS preparationMatches
      FROM orchestration_v2_effect_outbox e WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence} AND status='pending'`;
    if (!row) return false;
    // Older queued effects contain only an event pointer. Refuse to recover
    // after a workspace edit when their original destination is unknown.
    if (
      !row.current ||
      !row.preparationMatches ||
      (openedWorkspace !== undefined && openedWorkspace !== row.current) ||
      (!row.legacy && row.requested !== row.current)
    )
      return yield* new TurnWorkspaceChanged({});
    if (row.legacy) {
      const changed = yield* sql`SELECT 1 FROM orchestration_events
        WHERE sequence>${event.sequence} AND (
          (stream_id=${event.payload.threadId} AND event_type='thread.meta-updated' AND json_type(payload_json,'$.worktreePath') IS NOT NULL) OR
          (stream_id=(SELECT project_id FROM projection_threads WHERE thread_id=${event.payload.threadId}) AND event_type='project.meta-updated' AND json_type(payload_json,'$.workspaceRoot') IS NOT NULL)
        ) LIMIT 1`;
      if (changed.length) return yield* new TurnWorkspaceChanged({});
    }
    return true;
  });
  const advancePreparation = (
    event: TurnStart,
    from: "worktree" | "setup" | "uncertain",
    to: "setup" | "released",
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        if (!(yield* validateWorkspace(event))) return false;
        return yield* preparations.transition(event, from, to);
      }),
    );
  const prepareWorktree = (event: TurnStart, branch: string, path: string, root: string) =>
    sql.withTransaction(
      Effect.gen(function* () {
        if (!(yield* validateWorkspace(event, path))) return false;
        if (!(yield* preparations.progress(event, branch, path, root)))
          return yield* new TurnWorkspaceChanged({});
        return true;
      }),
    );

  // Runs inside EventSink's transaction. The pending condition is the same
  // boundary used by claim, so only one of cancellation and send can win.
  const cancelQueued = Effect.fn("EffectOutbox.cancelQueued")(function* (
    command: OrchestrationV2QueuedRunCancel | OrchestrationV2RunInterrupt,
    at: string,
  ) {
    const [row] = yield* sql<{ messageId: MessageId }>`UPDATE orchestration_v2_effect_outbox
      SET status='cancelled',updated_at=${at},completed_at=${at}
      WHERE thread_id=${command.threadId} AND effect_id=${command.runId}
        AND status='pending' AND effect_type IN ('provider-turn.start','provider-turn.wait')
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
          WHERE run_id=${command.runId} AND thread_id=${command.threadId}
            AND (status='preparing' OR (status='queued' AND ${command.type}='queued-run.cancel')))
      RETURNING (SELECT json_extract(payload_json,'$.userMessageId')
        FROM orchestration_v2_projection_runs WHERE run_id=${command.runId}) AS "messageId"`;
    if (!row) return undefined;
    yield* runs.settle(command.runId, "cancelled", at);
    return row.messageId;
  });
  const record = Effect.fn("EffectOutbox.record")(function* (
    event: OrchestrationEvent,
    command?: OrchestrationCommand,
  ) {
    if (
      event.type === "thread.reverted" ||
      event.type === "thread.deleted" ||
      event.type === "thread.created" ||
      (event.type === "thread.activity-appended" &&
        event.payload.activity.kind === "context-compaction")
    ) {
      yield* handoffs.invalidate(event.payload.threadId);
      if (event.type === "thread.reverted")
        yield* handoffs.restoreAfterRewind(event.payload.threadId, event.eventId);
      if (event.type === "thread.deleted" || event.type === "thread.created")
        yield* sql`DELETE FROM orchestration_v2_context_boundaries WHERE thread_id=${event.payload.threadId}`;
      if (event.type !== "thread.activity-appended")
        yield* mergeBacks.invalidate(event.payload.threadId);
    }
    yield* preparations.invalidate(event);
    switch (event.type) {
      case "thread.message-sent":
        if (event.payload.restart) yield* restart.record(event);
        if (event.payload.steerTargetRunId) yield* steering.record(event, command);
        return;
      case "thread.session-set": {
        if (!event.payload.backgroundWake) return;
        // Delivery happened in the provider. Record its receipt, including
        // workspace and sequence, so recovery and steering can verify it.
        yield* sql`INSERT INTO orchestration_v2_effect_outbox
          (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at,completed_at)
          VALUES (${event.eventId},${event.sequence},${event.commandId ?? event.eventId},${event.payload.threadId},
          'provider-turn.wake',json_object('eventSequence',${event.sequence},'workspace',${currentWorkspace(event)}),
          'succeeded',${event.occurredAt},${event.occurredAt},${event.occurredAt},${event.occurredAt})`;
        return;
      }
      case "thread.turn-start-requested":
        if (event.payload.preparationRetry) return;
        if (event.payload.restartAttemptOrdinal !== undefined && event.payload.releasedRunId) {
          // Rotate the start pointer. A delayed acknowledgement for any older
          // attempt still carries its original sequence and cannot claim this one.
          yield* sql`UPDATE orchestration_v2_effect_outbox SET effect_type='provider-turn.start',event_sequence=${event.sequence},
            status='pending',completed_at=NULL,updated_at=${event.occurredAt},last_error=NULL,
            payload_json=json_set(payload_json,'$.eventSequence',${event.sequence})
            WHERE effect_id=${event.payload.releasedRunId} AND status='succeeded' AND effect_type IN ('provider-turn.start','provider-turn.wake')`;
          return;
        }
        if (event.payload.releasedRunId !== undefined) {
          // Keep the admitted workspace, creation time and original command ID.
          yield* sql`UPDATE orchestration_v2_effect_outbox SET effect_type='provider-turn.start',
            event_sequence=${event.sequence},updated_at=${event.occurredAt},
            payload_json=json_set(payload_json,'$.eventSequence',${event.sequence})
            WHERE effect_id=${event.payload.releasedRunId} AND status='pending' AND effect_type='provider-turn.wait'`;
        } else {
          yield* sql`
          INSERT INTO orchestration_v2_effect_outbox
            (effect_id,event_sequence,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
          VALUES (${runIdForTurn(event)},${event.sequence},${event.commandId ?? runIdForTurn(event)},${event.payload.threadId},
          ${event.payload.queueAfterActive ? "provider-turn.wait" : "provider-turn.start"},json_object('eventSequence',${event.sequence},'workspace',${currentWorkspace(event)}),'pending',${event.occurredAt},${event.occurredAt},${event.occurredAt})
        `;
        }
        const launch = event.payload.deferredLaunch;
        if (launch) {
          yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json=json_set(payload_json,
            '$.branch',${launch.workspaceStrategy.branch ?? null},'$.projectRoot',${launch.projectRoot},'$.phase',${launch.workspaceStrategy.type === "root" ? "released" : (launch.continueFrom ?? "worktree")})
            WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence} AND status='pending'`;
          if (event.payload.releasedRunId)
            yield* sql`UPDATE orchestration_v2_projection_runs SET status='preparing',
              payload_json=json_set(payload_json,'$.status','preparing','$.workspacePreparation',json(${encodeStrategy(launch.workspaceStrategy)}))
              WHERE run_id=${event.payload.releasedRunId} AND thread_id=${event.payload.threadId} AND status='queued'`;
        }
        return;
      case "thread.deleted":
        yield* sql`DELETE FROM orchestration_v2_native_fork_points WHERE thread_id=${event.payload.threadId}`;
        yield* sql`DELETE FROM orchestration_v2_thread_forks WHERE thread_id=${event.payload.threadId}`;
        yield* sql`DELETE FROM orchestration_v2_workspace_checkpoint_bases WHERE thread_id=${event.payload.threadId}`;
        yield* sql`DELETE FROM orchestration_v2_pending_context_handoffs WHERE thread_id=${event.payload.threadId}`;
        return yield* retireDeletedProviderWork(sql, event.payload);
      case "thread.archived":
      case "thread.reverted":
      case "thread.session-stop-requested":
      case "thread.turn-interrupt-requested":
        // Removing one waiting message has no effect on the current turn.
        if (
          event.type === "thread.turn-interrupt-requested" &&
          event.payload.queuedMessageId !== undefined
        )
          return;
        yield* sql`UPDATE orchestration_v2_effect_outbox SET status='cancelled',updated_at=${event.occurredAt},completed_at=${event.occurredAt}
          WHERE thread_id=${event.payload.threadId}
          AND ((status='pending' AND effect_type='provider-turn.steer')
            OR (status IN ('pending','running') AND effect_type='provider-turn.restart'))
            AND ${event.type !== "thread.turn-interrupt-requested" || !event.payload.turnId ? sql`1` : sql`json_extract(payload_json,'$.turnId')=${event.payload.turnId}`}`;
        // An interrupt targeting a concrete running turn must not cancel a later message.
        if (event.type === "thread.turn-interrupt-requested" && event.payload.turnId !== undefined)
          return;
        const cancelled = yield* sql<{ effect_id: string }>`
          UPDATE orchestration_v2_effect_outbox
          SET status='cancelled',updated_at=${event.occurredAt},completed_at=${event.occurredAt}
          WHERE thread_id=${event.payload.threadId} AND status='pending' AND effect_type IN ('provider-turn.start','provider-turn.wait') RETURNING effect_id
        `;
        for (const row of cancelled)
          yield* runs.settle(row.effect_id, "cancelled", event.occurredAt);
    }
  });
  const pending = (after: number, through: number) => sql<{
    event_sequence: number;
    effect_id: string;
  }>`
    SELECT event_sequence,effect_id FROM orchestration_v2_effect_outbox
    WHERE status='pending' AND effect_type IN ('provider-turn.start','provider-turn.wait','provider-turn.steer','provider-turn.restart')
      AND event_sequence>${after} AND event_sequence<=${through}
    ORDER BY event_sequence LIMIT 128
  `;
  const hasStartStatus = (event: TurnStart, status: "pending" | "cancelled") =>
    sql`
    SELECT 1 FROM orchestration_v2_effect_outbox
    WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence} AND status=${status} AND effect_type='provider-turn.start'
  `.pipe(Effect.map((rows) => rows.length === 1));

  // Only one consumer may cross the external send boundary. An interrupted
  // send has an unknown outcome, so never replay a running effect blindly.
  const claim = (
    event: TurnStart,
    selection: ModelSelection,
    runtimeMode: RuntimeMode,
    openedWorkspace: string | undefined,
    nativeThreadId: string | undefined,
    handoffId: ContextHandoffId | undefined,
    identity: string | undefined,
    previousRunId: string | undefined,
    mergeBackId?: string,
    handoffPositions?: readonly number[],
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const ids = event.metadata.delegatedCompletion?.questionIds;
        if (ids && !(yield* hasOpenQuestion(sql, ids))) return false;
        if (!(yield* validateWorkspace(event, openedWorkspace))) return false;
        const [row] = yield* sql<{ updated_at: string }>`
        UPDATE orchestration_v2_effect_outbox
        SET status='running',attempt_count=attempt_count+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence}
          AND thread_id=${event.payload.threadId} AND status='pending' AND effect_type='provider-turn.start'
          AND (json_type(payload_json,'$.phase') IS NULL OR json_extract(payload_json,'$.phase')='released')
        RETURNING updated_at`;
        if (!row) return false;
        if (event.payload.freshContext)
          yield* handoffs.startFresh(event.payload.threadId, runIdForTurn(event));
        if (mergeBackId && !(yield* mergeBacks.consume(event.payload.threadId, mergeBackId)))
          return yield* new ContextHandoffChanged({});
        if (
          handoffId &&
          !(yield* handoffs.consume(event.payload.threadId, handoffId, selection.instanceId))
        ) {
          return yield* new ContextHandoffChanged({});
        }
        if (
          !(yield* handoffs.remember(
            event.payload.threadId,
            selection.instanceId,
            runIdForTurn(event),
            identity,
            previousRunId,
          ))
        ) {
          return yield* new ContextHandoffChanged({});
        }
        const handoff =
          handoffId && handoffPositions?.length
            ? yield* describeHandoff(sql, event.payload.threadId, selection, handoffPositions)
            : undefined;
        yield* runs.start(
          event,
          selection,
          runtimeMode,
          row.updated_at,
          nativeThreadId,
          handoffId,
          handoff,
        );
        return true;
      }),
    );
  const finish = (
    event: TurnStart,
    outcome: "failed" | "cancelled" | "interrupted" | { turnId: TurnId },
    expected: "running" | "pending",
  ) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const status =
          typeof outcome !== "string"
            ? "succeeded"
            : outcome === "interrupted"
              ? "cancelled"
              : outcome;
        const [row] = yield* sql<{ updated_at: string }>`
        UPDATE orchestration_v2_effect_outbox
        SET status=${status},updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence} AND status=${expected} RETURNING updated_at`;
        if (!row) return;
        // A send can fail before the session error event is published. Block
        // delivery in the same transaction that frees the active run slot.
        if (outcome === "failed") yield* setQueueHeld(event.payload.threadId, true);
        if (typeof outcome === "string")
          yield* runs.settle(runIdForTurn(event), outcome, row.updated_at);
        else
          yield* runs.acknowledge(
            event.payload.threadId,
            runIdForTurn(event),
            outcome.turnId,
            row.updated_at,
          );
      }),
    );
  return {
    steering,
    restart,
    preparations,
    prepareWorktree,
    advancePreparation,
    handoffs,
    mergeBacks,
    record,
    nextWaiting,
    setQueueHeld,
    reorderWaiting,
    cancelQueued,
    pending,
    isPending: (event: TurnStart) => hasStartStatus(event, "pending"),
    isCancelled: (event: TurnStart) => hasStartStatus(event, "cancelled"),
    claim,
    finish,
    runs,
    validateWorkspace,
  };
});
