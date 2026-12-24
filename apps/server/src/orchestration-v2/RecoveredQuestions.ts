import {
  EventId,
  MessageId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type OrchestrationEvent,
  type ThreadId,
  type RunId,
  type TurnId,
  type OrchestrationThread,
  type ApprovalRequestId,
  type OrchestrationCommand,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import type { makeRunProjection } from "./RunProjection.ts";
import { decodeQuestion, decodeQuestionAnswers, matchAnswers } from "./DelegatedQuestions.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

type Runs = Effect.Success<typeof makeRunProjection>;
type Base = Omit<OrchestrationEvent, "sequence">;
interface Pending {
  runId: RunId;
  requestId: ApprovalRequestId;
  turnId: TurnId;
  ordinal: number;
  payload: string;
  answer: string | null;
}

// Called inside the startup or session reconciliation transaction. Only a
// confirmed, unanswered request from this attempt can retain run ownership.
export const parkQuestions = Effect.fn("RecoveredQuestions.park")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  at: string,
) {
  const [existing] = yield* sql<{
    runId: RunId;
  }>`SELECT run_id AS runId FROM orchestration_v2_recovered_questions WHERE thread_id=${threadId} LIMIT 1`;
  if (existing) return existing.runId;
  const [active] = yield* sql<{
    runId: RunId;
    turnId: TurnId;
    count: number;
    attemptId: string;
    sequence: number;
  }>`
 SELECT r.run_id AS runId,a.provider_turn_id AS turnId,t.pending_user_input_count AS count,a.attempt_id AS attemptId,e.event_sequence AS sequence
 FROM projection_threads t JOIN orchestration_v2_projection_runs r ON r.thread_id=t.thread_id
 JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId') AND a.run_id=r.run_id
 JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id
 JOIN projection_thread_sessions s ON s.thread_id=t.thread_id
 WHERE t.thread_id=${threadId} AND t.pending_user_input_count>0 AND t.pending_approval_count=0
 AND t.deleted_at IS NULL AND t.archived_at IS NULL AND r.status='running' AND a.status='running'
 AND s.active_turn_id=a.provider_turn_id AND s.provider_instance_id=a.provider_instance_id
 AND e.status='succeeded' AND e.effect_type IN ('provider-turn.start','provider-turn.wake')
 AND NOT EXISTS(SELECT 1 FROM orchestration_events stop WHERE stop.aggregate_kind='thread' AND stop.stream_id=t.thread_id AND stop.sequence>e.event_sequence
  AND (stop.event_type IN ('thread.session-stop-requested','thread.reverted') OR
  (stop.event_type='thread.turn-interrupt-requested' AND json_extract(stop.payload_json,'$.queuedMessageId') IS NULL)))
 LIMIT 1`;
  if (!active) return;
  const candidates = yield* sql<{ activityId: string; payload: string }>`
 SELECT a.activity_id AS activityId,a.payload_json AS payload FROM projection_thread_activities a
 WHERE a.thread_id=${threadId} AND a.turn_id=${active.turnId} AND a.kind='user-input.requested'
 AND NOT EXISTS (SELECT 1 FROM projection_thread_activities b WHERE b.thread_id=a.thread_id
    AND b.kind IN ('user-input.requested','user-input.resolved')
    AND (b.created_at,b.activity_id)>(a.created_at,a.activity_id)
    AND json_extract(b.payload_json,'$.requestId')=json_extract(a.payload_json,'$.requestId'))
 AND NOT EXISTS (SELECT 1 FROM orchestration_events sent WHERE sent.aggregate_kind='thread' AND sent.stream_id=a.thread_id
    AND sent.event_type='thread.user-input-response-requested' AND sent.sequence>${active.sequence}
    AND json_extract(sent.payload_json,'$.requestId')=json_extract(a.payload_json,'$.requestId'))
 ORDER BY a.created_at,a.activity_id LIMIT 501`;
  if (candidates.length > 500 || candidates.length !== active.count) return;
  const questions = candidates.map((a) => Option.getOrUndefined(decodeQuestion(a.payload)));
  if (
    questions.some((q) => !q || new Set(q.questions.map((f) => f.id)).size !== q.questions.length)
  )
    return;
  for (const [index, row] of candidates.entries()) {
    yield* sql`INSERT INTO orchestration_v2_recovered_questions(thread_id,request_id,run_id,activity_id)
   VALUES(${threadId},${questions[index]!.requestId},${active.runId},${row.activityId})`;
  }
  // The run is waiting on input. The interrupted attempt cannot receive
  // callbacks, steer messages or settle against a late provider terminal.
  yield* sql`UPDATE orchestration_v2_projection_run_attempts SET status='interrupted',
 payload_json=json_set(payload_json,'$.status','interrupted','$.completedAt',${at})
 WHERE attempt_id=${active.attemptId}`;
  return active.runId;
});

const recoveredQuestions = (sql: SqlClient.SqlClient, threadId: ThreadId) => sql<Pending>`
 SELECT q.run_id AS runId,q.request_id AS requestId,a.turn_id AS turnId,p.attempt_ordinal AS ordinal,
 a.payload_json AS payload,q.answer_text AS answer FROM orchestration_v2_recovered_questions q
 JOIN projection_thread_activities a ON a.thread_id=q.thread_id AND a.activity_id=q.activity_id
 JOIN orchestration_v2_projection_runs r ON r.thread_id=q.thread_id AND r.run_id=q.run_id AND r.status='running'
 JOIN orchestration_v2_projection_run_attempts p ON p.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
  AND p.status='interrupted' AND p.provider_turn_id=a.turn_id AND p.run_id=r.run_id
 WHERE q.thread_id=${threadId} ORDER BY a.created_at,a.activity_id`;

function resolved(
  base: Base,
  threadId: ThreadId,
  row: Pending,
  index: number,
  cancelled = false,
): Base {
  const id = EventId.make(base.eventId + "-close-" + index);
  return {
    ...base,
    eventId: id,
    metadata: {},
    type: "thread.activity-appended",
    payload: {
      threadId,
      activity: {
        id,
        kind: "user-input.resolved",
        tone: "info",
        createdAt: base.occurredAt,
        turnId: row.turnId,
        summary: cancelled ? "Question cancelled" : "Question answered",
        payload: { requestId: row.requestId, recovered: true },
      },
    },
  };
}

export const answerRecovered = Effect.fn("RecoveredQuestions.answer")(function* (
  sql: SqlClient.SqlClient,
  runs: Runs,
  thread: OrchestrationThread | undefined,
  command: Extract<OrchestrationCommand, { type: "thread.user-input.respond" }>,
  base: Base,
) {
  const { threadId, requestId } = command;
  const pending = yield* recoveredQuestions(sql, threadId);
  if (!pending.length) return;
  const invalid = new OrchestrationCommandInvariantError({
    commandType: command.type,
    detail: "This saved question cannot be answered in the current session.",
  });
  const row = pending.find((q) => q.requestId === requestId);
  if (
    !thread ||
    thread.deletedAt ||
    thread.archivedAt ||
    thread.session?.activeTurnId ||
    !row ||
    row.answer !== null
  )
    return yield* invalid;
  const input = Option.getOrUndefined(decodeQuestion(row.payload));
  const answers = Option.getOrUndefined(decodeQuestionAnswers(command.answers));
  const matched = input && answers ? matchAnswers(input.questions, answers) : undefined;
  if (!input || !matched || input.requestId !== requestId) return yield* invalid;
  const run = yield* runs.getById(row.runId);
  if (
    !run ||
    thread.modelSelection.instanceId !== run.providerInstanceId ||
    thread.session?.providerInstanceId !== run.providerInstanceId
  )
    return yield* invalid;
  const text = input.questions
    .map((q) => {
      const answer = matched[q.id]!;
      return q.question + "\n" + (typeof answer === "string" ? answer : answer.join(", "));
    })
    .join("\n\n");
  const events = [resolved(base, threadId, row, 0)];
  const body =
    "Answers to the questions from the interrupted turn:\n\n" +
    pending
      .map((q) => (q === row ? text : q.answer))
      .filter(Boolean)
      .join("\n\n");
  if (body.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS)
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: "Shorten the answers to fit in one message.",
    });
  if (pending.some((q) => q !== row && q.answer === null)) {
    yield* sql`UPDATE orchestration_v2_recovered_questions SET answer_text=${text} WHERE thread_id=${threadId} AND request_id=${requestId}`;
    return events;
  }
  const messageId = MessageId.make("async-answer:" + base.eventId);
  const createdAt = base.occurredAt;
  const messageEvent = EventId.make(base.eventId + "-message");
  yield* runs.supersede(run, messageId, run.modelSelection, createdAt);
  events.push(
    {
      ...base,
      eventId: messageEvent,
      metadata: {},
      type: "thread.message-sent",
      payload: {
        threadId,
        messageId,
        role: "user",
        text: body,
        attachments: [],
        turnId: null,
        streaming: false,
        createdAt,
        updatedAt: createdAt,
      },
    },
    {
      ...base,
      eventId: EventId.make(base.eventId + "-resume"),
      causationEventId: messageEvent,
      metadata: {},
      type: "thread.turn-start-requested",
      payload: {
        threadId,
        messageId,
        createdAt,
        releasedRunId: run.id,
        restartAttemptOrdinal: row.ordinal + 1,
        recoveredAnswer: true,
        modelSelection: run.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      },
    },
  );
  return events;
});

const cancelRecovered = Effect.fn("RecoveredQuestions.cancel")(function* (
  sql: SqlClient.SqlClient,
  runs: Runs,
  threadId: ThreadId,
  base: Base,
  runId?: RunId,
) {
  const pending = yield* recoveredQuestions(sql, threadId);
  const first = pending[0];
  if (!first || (runId && runId !== first.runId)) return;
  yield* runs.settle(first.runId, "cancelled", base.occurredAt);
  return {
    id: first.runId,
    turnId: first.turnId,
    events: pending
      .filter((q) => q.answer === null)
      .map((q, i) => resolved(base, threadId, q, i, true)),
  };
});

// Prepare response routing before persistence. Apply the actual answer only
// after the notice store has verified the parent or linked server claim.
export const prepareRecoveredQuestions = Effect.fn("RecoveredQuestions.prepare")(function* (
  sql: SqlClient.SqlClient,
  runs: Runs,
  command: OrchestrationCommand,
  events: Base[],
  threads: readonly OrchestrationThread[],
) {
  if (
    command.type === "thread.session.set" &&
    command.session.status === "error" &&
    command.reconcileAfterRestart &&
    (yield* parkQuestions(sql, command.threadId, command.createdAt))
  ) {
    const base = events.find((event) => event.type === "thread.session-set");
    if (base && "session" in base.payload)
      events[events.indexOf(base)] = {
        ...base,
        payload: {
          ...base.payload,
          session: {
            ...base.payload.session,
            lastError:
              "The server restarted. Answer the saved questions to continue in a new turn.",
          },
        },
      };
  }
  if (command.type === "thread.user-input.respond") {
    const [closed] = yield* sql<{
      recovered: number;
    }>`SELECT json_extract(payload_json,'$.recovered') AS recovered
             FROM projection_thread_activities WHERE thread_id=${command.threadId}
             AND kind IN ('user-input.requested','user-input.resolved')
             AND json_extract(payload_json,'$.requestId')=${command.requestId}
             ORDER BY created_at DESC,activity_id DESC LIMIT 1`;
    if (closed?.recovered)
      return yield* new OrchestrationCommandInvariantError({
        commandType: command.type,
        detail: "This saved question is already closed.",
      });
    const base = events[0];
    if (
      base?.type === "thread.user-input-response-requested" &&
      "requestId" in base.payload &&
      (yield* sql`SELECT 1 FROM orchestration_v2_recovered_questions WHERE thread_id=${command.threadId} LIMIT 1`)
        .length
    ) {
      events[0] = { ...base, payload: { ...base.payload, asMessage: true } };
    }
  }
  const first = events[0];
  const stoppedQuestion =
    first &&
    "threadId" in command &&
    (command.type === "run.interrupt" ||
      command.type === "thread.turn.interrupt" ||
      command.type === "thread.session.stop" ||
      command.type === "thread.archive" ||
      command.type === "thread.delete" ||
      command.type === "thread.checkpoint.revert")
      ? yield* cancelRecovered(
          sql,
          runs,
          command.threadId,
          first,
          command.type === "run.interrupt" ? command.runId : undefined,
        )
      : undefined;
  if (stoppedQuestion && first && "threadId" in command) {
    events.unshift(...stoppedQuestion.events);
    const session = threads.find((t) => t.id === command.threadId)?.session;
    if (session?.status === "error" && !session.activeTurnId) {
      events.unshift({
        ...first,
        eventId: EventId.make(first.eventId + "-dismiss"),
        metadata: {},
        type: "thread.session-set",
        payload: {
          threadId: command.threadId,
          session: { ...session, status: "stopped", lastError: null, updatedAt: first.occurredAt },
        },
      });
    }
  }

  return stoppedQuestion;
});
