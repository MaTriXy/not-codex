import type {
  OrchestrationCommand,
  OrchestrationEvent,
  RunId,
  ThreadId,
} from "@notcodex/contracts";
import { invalidatesPreparedRun, invalidatesUnsentRun } from "@notcodex/shared/waitingRuns";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { runIdForTurn, type TurnStart } from "./QueuedRunOrder.ts";

type PreparationFailure = Extract<OrchestrationCommand, { type: "prepared-run.fail" }>;
type Retry = Extract<OrchestrationCommand, { type: "prepared-run.retry" }>;

// A failed preparation has no provider attempt. Keep the original event
// pointer and workspace in the outbox until retry or invalidation.
export const makePreparedRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Called in the same transaction as the workspace check. Store the
  // destination before Git starts so recovery cannot adopt a different branch.
  const progress = Effect.fn("PreparedRun.progress")(function* (
    event: TurnStart,
    branch: string,
    worktreePath: string,
    projectRoot: string,
  ) {
    const id = runIdForTurn(event);
    const rows = yield* sql`UPDATE orchestration_v2_effect_outbox SET
      payload_json=json_set(payload_json,'$.branch',${branch},'$.projectRoot',${projectRoot},'$.workspace',${worktreePath})
      WHERE effect_id=${id} AND thread_id=${event.payload.threadId} AND event_sequence=${event.sequence}
        AND status='pending' AND effect_type='provider-turn.start' AND attempt_count=0
        AND EXISTS (SELECT 1 FROM projection_threads t JOIN projection_projects p ON t.project_id=p.project_id
          WHERE t.thread_id=${event.payload.threadId} AND t.branch=${branch}
          AND t.worktree_path=${worktreePath} AND p.workspace_root=${projectRoot}
          AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL)
      RETURNING effect_id`;
    if (!rows.length) return false;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='preparing',
      payload_json=json_set(payload_json,'$.status','preparing',
        '$.workspacePreparation',json_object('type','existing_worktree','branch',${branch},'worktreePath',${worktreePath}))
      WHERE run_id=${id} AND thread_id=${event.payload.threadId} AND status='queued'`;
    return true;
  });

  // The phase survives a retry and is keyed to its current request sequence.
  const phase = Effect.fn("PreparedRun.phase")(function* (event: TurnStart) {
    const [row] = yield* sql<{ phase: "worktree" | "setup" | "uncertain" | "released" }>`
      SELECT json_extract(payload_json,'$.phase') AS phase FROM orchestration_v2_effect_outbox
      WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence}
        AND thread_id=${event.payload.threadId} AND status='pending' AND effect_type='provider-turn.start'`;
    return row?.phase;
  });
  const transition = Effect.fn("PreparedRun.transition")(function* (
    event: TurnStart,
    from: "worktree" | "setup" | "uncertain",
    to: "setup" | "released",
  ) {
    const rows =
      yield* sql`UPDATE orchestration_v2_effect_outbox SET payload_json=json_set(payload_json,'$.phase',${to})
      WHERE effect_id=${runIdForTurn(event)} AND event_sequence=${event.sequence} AND thread_id=${event.payload.threadId}
        AND status='pending' AND effect_type='provider-turn.start' AND json_extract(payload_json,'$.phase')=${from}
      RETURNING effect_id`;
    return rows.length === 1;
  });

  const fail = Effect.fn("PreparedRun.fail")(function* (command: PreparationFailure) {
    const { threadId, runId, branch, worktreePath, createdAt } = command;
    const rows = yield* sql`UPDATE orchestration_v2_effect_outbox SET
      payload_json=CASE WHEN json_extract(payload_json,'$.phase')='setup'
        THEN json_set(payload_json,'$.phase','uncertain') ELSE payload_json END,
      effect_type='provider-turn.prepare-failed',status='failed',updated_at=${createdAt},completed_at=${createdAt}
      WHERE effect_id=${runId} AND thread_id=${threadId} AND status='pending'
        AND effect_type='provider-turn.start' AND event_sequence=${command.requestSequence}
        AND attempt_count=0 AND json_extract(payload_json,'$.workspace')=${worktreePath}
        AND json_extract(payload_json,'$.branch')=${branch}
        AND EXISTS (SELECT 1 FROM projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
          WHERE t.thread_id=${threadId} AND t.worktree_path=${worktreePath} AND t.branch=${branch}
            AND p.workspace_root=json_extract(orchestration_v2_effect_outbox.payload_json,'$.projectRoot')
            AND t.archived_at IS NULL AND t.deleted_at IS NULL AND p.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
          AND event_sequence>${command.requestSequence} AND effect_type='provider-turn.start')
      RETURNING effect_id`;
    if (!rows.length)
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "The workspace preparation is no longer pending.",
      });
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='failed',completed_at=${createdAt},
      payload_json=json_set(payload_json,'$.status','failed','$.completedAt',${createdAt})
      WHERE run_id=${runId} AND thread_id=${threadId} AND status='preparing'`;
  });

  const unfinishedLaunch = Effect.fn("PreparedRun.unfinishedLaunch")(function* (
    threadId: ThreadId,
    path: string,
  ) {
    const [last] = yield* sql<{
      runId: RunId;
      sequence: number;
      phase: "worktree" | "setup" | "uncertain";
    }>`
      SELECT * FROM (
        SELECT effect_id AS "runId",event_sequence AS sequence,json_extract(payload_json,'$.phase') AS phase
        FROM orchestration_v2_effect_outbox
        WHERE thread_id=${threadId} AND json_type(payload_json,'$.phase') IS NOT NULL
          AND json_extract(payload_json,'$.workspace')=${path}
        ORDER BY event_sequence DESC LIMIT 1
      ) WHERE phase IN ('worktree','setup','uncertain')`;
    return last;
  });
  const originalSequence = Effect.fn("PreparedRun.originalSequence")(function* (command: Retry) {
    const [row] = yield* sql<{ sequence: number }>`SELECT event_sequence AS sequence
      FROM orchestration_v2_effect_outbox WHERE effect_id=${command.runId} AND thread_id=${command.threadId}
      AND effect_type='provider-turn.prepare-failed' AND status='failed' AND attempt_count=0`;
    return row?.sequence;
  });

  const retry = Effect.fn("PreparedRun.retry")(function* (command: Retry, event: TurnStart) {
    const { runId, threadId } = command;
    const rows = yield* sql`UPDATE orchestration_v2_effect_outbox AS e SET
      effect_type='provider-turn.start',status='pending',event_sequence=${event.sequence},
      updated_at=${event.occurredAt},completed_at=NULL,payload_json=json_set(payload_json,'$.eventSequence',${event.sequence})
      WHERE effect_id=${runId} AND e.thread_id=${threadId} AND e.status='failed'
        AND effect_type='provider-turn.prepare-failed' AND attempt_count=0
        AND EXISTS (SELECT 1 FROM projection_threads t JOIN projection_projects p ON t.project_id=p.project_id
          JOIN projection_thread_messages m ON m.thread_id=t.thread_id
          WHERE t.thread_id=e.thread_id AND t.deleted_at IS NULL AND t.archived_at IS NULL AND p.deleted_at IS NULL
            AND m.message_id=${event.payload.messageId} AND m.role='user' AND m.turn_id IS NULL
            AND t.worktree_path=json_extract(e.payload_json,'$.workspace')
            AND t.branch=json_extract(e.payload_json,'$.branch') AND p.workspace_root=json_extract(e.payload_json,'$.projectRoot'))
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts WHERE run_id=${runId})
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}
          AND status IN ('preparing','starting','running'))
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${threadId}
          AND status='pending' AND effect_type='provider-turn.start')
        AND NOT EXISTS (SELECT 1 FROM projection_thread_sessions WHERE thread_id=${threadId} AND status IN ('starting','running'))
      RETURNING effect_id`;
    if (!rows.length)
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "The workspace preparation is stale or another run is active.",
      });
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='preparing',completed_at=NULL,
      payload_json=json_set(payload_json,'$.status','preparing','$.completedAt',NULL)
      WHERE run_id=${runId} AND thread_id=${threadId} AND status='failed'`;
  });

  // Reserve only an unclaimed start. A delivered prompt or a setup
  // failure has a different recovery path and must never be resent here.
  const markUnsent = Effect.fn("PreparedRun.markUnsent")(function* (
    threadId: ThreadId,
    runId: RunId,
    sequence: number,
    at: string,
  ) {
    const [row] = yield* sql`UPDATE orchestration_v2_effect_outbox
      SET effect_type='provider-turn.workspace-missing',status='failed',updated_at=${at},completed_at=${at}
      WHERE thread_id=${threadId} AND effect_id=${runId} AND event_sequence=${sequence}
        AND effect_type='provider-turn.start' AND status='pending' AND attempt_count=0
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_run_attempts WHERE run_id=${runId})
      RETURNING effect_id`;
    return !!row;
  });

  // Only a confirmed provider interruption creates a native resume option.
  // A Stop request can race with a successful reply.
  const markInterrupted = Effect.fn("PreparedRun.markInterrupted")(function* (
    threadId: ThreadId,
    instanceId: string,
    turnId: string,
  ) {
    const [row] = yield* sql<{ runId: RunId }>`UPDATE orchestration_v2_effect_outbox
      SET effect_type='provider-turn.interrupted'
      WHERE thread_id=${threadId} AND effect_type='provider-turn.start' AND status='succeeded'
        AND effect_id=(SELECT b.run_id FROM orchestration_v2_provider_returns b
          JOIN orchestration_v2_projection_run_attempts a ON a.run_id=b.run_id AND a.thread_id=b.thread_id
          WHERE b.thread_id=${threadId} AND b.provider_instance_id=${instanceId}
            AND a.provider_turn_id=${turnId} AND a.status='running'
            AND json_extract(a.payload_json,'$.nativeThreadId')!='')
      RETURNING effect_id AS runId`;
    return row?.runId;
  });

  const resumeSequence = Effect.fn("PreparedRun.resumeSequence")(function* (
    command: Extract<OrchestrationCommand, { type: "run.resume" }>,
  ) {
    const [row] = yield* sql<{ sequence: number }>`SELECT e.event_sequence AS sequence
      FROM orchestration_v2_effect_outbox e
      JOIN orchestration_v2_projection_runs r ON r.run_id=e.effect_id AND r.thread_id=e.thread_id
      JOIN projection_thread_messages m ON m.thread_id=r.thread_id
        AND m.message_id=json_extract(r.payload_json,'$.userMessageId')
      WHERE e.thread_id=${command.threadId} AND e.effect_id=${command.runId}
        AND (m.role='user' OR (m.role='system' AND EXISTS (
          SELECT 1 FROM orchestration_events source WHERE source.sequence=e.event_sequence
          AND json_extract(source.payload_json,'$.worktreeHandoffTurnId') IS NOT NULL
        ))) AND ${
          command.native
            ? sql`e.effect_type='provider-turn.interrupted' AND e.status='succeeded' AND r.status='interrupted'`
            : sql`e.effect_type='provider-turn.workspace-missing' AND e.status='failed' AND e.attempt_count=0
            AND r.status='failed' AND m.turn_id IS NULL`
        }
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox other
          WHERE other.thread_id=e.thread_id AND other.status IN ('pending','running')
          AND other.effect_type!='provider-turn.wait')`;
    return row?.sequence;
  });

  const invalidate = (event: OrchestrationEvent) =>
    invalidatesPreparedRun(event) && "threadId" in event.payload
      ? sql`UPDATE orchestration_v2_effect_outbox SET effect_type='provider-turn.start'
          WHERE thread_id=${event.payload.threadId} AND (effect_type IN ('provider-turn.prepare-failed','provider-turn.interrupted')
            OR (${invalidatesUnsentRun(event) ? 1 : 0}=1 AND effect_type='provider-turn.workspace-missing'))`.pipe(
          Effect.asVoid,
        )
      : Effect.void;

  return {
    markUnsent,
    markInterrupted,
    resumeSequence,
    unfinishedLaunch,
    phase,
    transition,
    progress,
    fail,
    originalSequence,
    retry,
    invalidate,
  };
});

export const failedDeliveries = (sql: SqlClient.SqlClient, threadId: ThreadId | null) =>
  sql<{
    threadId: ThreadId;
    runId: RunId;
    kind: string;
  }>`SELECT thread_id AS "threadId",effect_id AS "runId",effect_type AS kind
    FROM orchestration_v2_effect_outbox WHERE ((status='failed'
    AND effect_type IN ('provider-turn.prepare-failed','provider-turn.workspace-missing'))
    OR (effect_type='provider-turn.interrupted' AND status='succeeded'))
    ${threadId === null ? sql`` : sql`AND thread_id=${threadId}`}`.pipe(
    Effect.map(
      (rows) =>
        new Map(
          rows.map((row) => [
            row.threadId,
            row.kind === "provider-turn.interrupted"
              ? { nativeResumeRunId: row.runId }
              : row.kind === "provider-turn.workspace-missing"
                ? { resumableRunId: row.runId }
                : { failedPreparationRunId: row.runId },
          ]),
        ),
    ),
  );
