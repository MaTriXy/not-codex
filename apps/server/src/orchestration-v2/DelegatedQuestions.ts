import { remoteQuestions } from "../peer/RemoteQuestions.ts";
import { receivedQuestions } from "../peer/ReceivedQuestions.ts";
import {
  ApprovalRequestId,
  EnvironmentId,
  EventId,
  ThreadId,
  TrimmedNonEmptyString,
  UserInputQuestion,
  type OrchestrationEvent,
  type ProviderInstanceId,
} from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

const answer = TrimmedNonEmptyString.check(Schema.isMaxLength(16000));
export const PendingRequestInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  action: Schema.Literals(["list", "read", "respond"]),
  threadId: ThreadId,
  requestId: Schema.optional(EventId),
  answers: Schema.optional(
    Schema.Record(TrimmedNonEmptyString, Schema.Union([answer, Schema.NonEmptyArray(answer)])),
  ),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const decodeQuestionAnswers = Schema.decodeUnknownOption(PendingRequestInput.fields.answers);
export const QuestionReply = Schema.Union([
  Schema.Struct({ requestId: EventId, questions: Schema.Array(UserInputQuestion) }),
  Schema.Struct({ sequence: Schema.Number }),
]);
export const PendingRequestResult = Schema.Union([
  Schema.Struct({ requestIds: Schema.Array(EventId) }),
  ...QuestionReply.members,
]);
const payload = Schema.Struct({
  requestId: ApprovalRequestId,
  questions: Schema.NonEmptyArray(
    UserInputQuestion.annotate({ parseOptions: { onExcessProperty: "error" } }),
  ),
});
const parse = Schema.decodeUnknownOption(payload);
export const decodeQuestion = Schema.decodeUnknownOption(Schema.fromJsonString(payload));
const request = Schema.decodeUnknownOption(
  Schema.Struct({ requestId: ApprovalRequestId, detail: Schema.optional(Schema.String) }),
);

const quoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));
// Some MCP clients send JSON-quoted field names. Prefer exact matches and
// reject duplicates after unwrapping, including collisions with literal IDs.
export function matchAnswers(
  questions: readonly UserInputQuestion[],
  answers: NonNullable<typeof PendingRequestInput.Type.answers>,
) {
  const fields = new Map(questions.map((q) => [q.id, q]));
  const entries = Object.entries(answers);
  if (fields.size !== questions.length || fields.size !== entries.length) return;
  const matched = new Map<string, (typeof answers)[string]>();
  for (const [key, value] of entries) {
    let id = key;
    if (!fields.has(id) && key.startsWith('"') && key.endsWith('"')) {
      const decoded = Option.getOrUndefined(quoted(key));
      id = decoded && fields.has(decoded) ? decoded : key.slice(1, -1);
    }
    const field = fields.get(id);
    if (
      !field ||
      matched.has(id) ||
      (!field.multiSelect && typeof value !== "string" && value.length !== 1)
    )
      return;
    matched.set(id, value);
  }
  return Object.fromEntries(matched);
}

// Check at the provider offer boundary for both an idle start and a steer.
export const hasOpenQuestion = (sql: SqlClient.SqlClient, ids: readonly EventId[]) =>
  sql`SELECT 1 FROM orchestration_v2_live_task_questions
      WHERE question_id IN ${sql.in(ids)} AND answer_event_id IS NULL
      UNION ALL SELECT 1 FROM peer_live_outgoing_questions WHERE question_id IN ${sql.in(ids)} LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

export const makeDelegatedQuestions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const received = receivedQuestions(sql);
  const record = Effect.fn("DelegatedQuestions.record")(function* (event: OrchestrationEvent) {
    if (event.type === "thread.activity-appended") {
      const { activity, threadId } = event.payload;
      if (activity.kind === "user-input.requested") {
        const input = parse(activity.payload);
        if (Option.isNone(input)) return;
        yield* received.open(threadId, event.eventId, input.value.requestId, activity.id);
        yield* sql`INSERT INTO orchestration_v2_task_questions(question_id,task_id,request_id,activity_id)
       SELECT ${event.eventId},n.task_id,${input.value.requestId},${activity.id}
       FROM orchestration_v2_pending_task_notices n
       JOIN orchestration_v2_projection_runs r ON r.run_id=n.run_id
       WHERE n.child_thread_id=${threadId} AND r.status IN ('starting','running')
       ON CONFLICT(task_id,request_id) DO UPDATE SET question_id=excluded.question_id,
          activity_id=excluded.activity_id,delivery='pending',answer_event_id=NULL
          WHERE activity_id<>excluded.activity_id`;
      } else if (
        activity.kind === "user-input.resolved" ||
        activity.kind === "provider.user-input.respond.failed"
      ) {
        const data = request(activity.payload);
        if (Option.isNone(data)) return;
        const match = sql`task_id IN (SELECT task_id FROM orchestration_v2_pending_task_notices WHERE child_thread_id=${threadId})
         AND request_id=${data.value.requestId}`;
        const closed =
          activity.kind === "user-input.resolved" ||
          /stale pending|unknown pending/i.test(data.value.detail ?? "");
        yield* received.resolve(threadId, data.value.requestId, closed);
        if (closed) yield* sql`DELETE FROM orchestration_v2_task_questions WHERE ${match}`;
        else
          yield* sql`UPDATE orchestration_v2_task_questions SET answer_event_id=NULL WHERE ${match}`;
      }
    }
    if (
      (event.type === "thread.turn-interrupt-requested" &&
        event.payload.queuedMessageId === undefined) ||
      event.type === "thread.session-stop-requested" ||
      event.type === "thread.archived"
    ) {
      yield* received.stop(event.payload.threadId);
      yield* sql`DELETE FROM orchestration_v2_task_questions WHERE task_id IN
      (SELECT task_id FROM orchestration_v2_pending_task_notices WHERE child_thread_id=${event.payload.threadId})`;
    }
    if (event.type === "thread.user-input-response-requested") {
      yield* received.claim(event);
      const answer = event.metadata.delegatedAnswer;
      const { threadId, requestId } = event.payload;
      const claimed =
        yield* sql`UPDATE orchestration_v2_task_questions SET answer_event_id=${event.eventId},delivery='sent'
      WHERE answer_event_id IS NULL AND question_id IN (SELECT question_id FROM orchestration_v2_live_task_questions
        WHERE child_thread_id=${threadId} AND request_id=${requestId}
        ${
          answer
            ? sql`AND question_id=${answer.questionId} AND parent_thread_id=${answer.parentThreadId}
          AND provider_instance_id=${answer.providerInstanceId}`
            : sql``
        })
      RETURNING question_id`;
      if (
        !claimed.length &&
        (answer ||
          (yield* sql`SELECT 1 FROM orchestration_v2_live_task_questions
       WHERE child_thread_id=${threadId} AND request_id=${requestId} AND answer_event_id IS NOT NULL`)
            .length)
      )
        return yield* new OrchestrationCommandInvariantError({
          commandType: "thread.user-input.respond",
          detail: "The delegated question was answered or is no longer pending.",
        });
    }
    const notice = event.metadata.delegatedCompletion;
    if (event.type === "thread.message-sent" && notice?.questionIds) {
      const match = sql`parent_thread_id=${event.payload.threadId} AND parent_run_id=${notice.parentRunId}
         AND provider_instance_id=${notice.providerInstanceId} AND deliver_after<=${yield* Clock.currentTimeMillis}
         AND task_id IN ${sql.in(notice.taskIds)} AND question_id IN ${sql.in(notice.questionIds)}
         AND can_notify`;
      const sent = yield* sql`UPDATE orchestration_v2_task_questions SET delivery='sent'
       WHERE question_id IN (SELECT question_id FROM orchestration_v2_live_task_questions
        WHERE ${match} AND answer_event_id IS NULL) RETURNING question_id`;
      const remote = yield* sql`UPDATE peer_outgoing_questions SET delivery='sent'
       WHERE question_id IN (SELECT question_id FROM peer_live_outgoing_questions WHERE ${match}) RETURNING question_id`;
      if (sent.length + remote.length !== notice.questionIds.length)
        return yield* new OrchestrationCommandInvariantError({
          commandType: "message.dispatch",
          detail: "A delegated question changed before delivery.",
        });
    }
  });
  const list = Effect.fn("DelegatedQuestions.list")(function* (
    parent: ThreadId,
    instance: ProviderInstanceId,
    child: ThreadId,
    unreadOnly = false,
  ) {
    const rows = yield* sql<{
      id: EventId;
    }>`SELECT question_id AS id FROM orchestration_v2_live_task_questions
    WHERE parent_thread_id=${parent} AND provider_instance_id=${instance} AND child_thread_id=${child}
    AND answer_event_id IS NULL AND (can_notify OR ${unreadOnly ? 1 : 0}=0) ORDER BY question_id`;
    return rows.map((r) => r.id);
  });
  const read = Effect.fn("DelegatedQuestions.read")(function* (
    parent: ThreadId,
    instance: ProviderInstanceId,
    child: ThreadId,
    id: EventId,
  ) {
    const [row] = yield* sql<{
      payload: string;
    }>`SELECT payload_json AS payload FROM orchestration_v2_live_task_questions
    WHERE parent_thread_id=${parent} AND provider_instance_id=${instance} AND child_thread_id=${child}
    AND question_id=${id} AND answer_event_id IS NULL`;
    return row ? Option.getOrUndefined(decodeQuestion(row.payload)) : undefined;
  });
  // A blocking wait owns the prompt only for the original parent run.
  // A read or a sent notification permanently acknowledges it.
  const acknowledge = (ids: readonly EventId[], waiting = false) =>
    ids.length
      ? sql`UPDATE orchestration_v2_task_questions SET delivery=${waiting ? "wait" : "sent"}
        WHERE question_id IN ${sql.in(ids)} AND delivery!='sent'`.pipe(Effect.asVoid)
      : Effect.void;
  const current = (eventId: EventId) =>
    sql`SELECT 1 FROM orchestration_v2_live_task_questions WHERE answer_event_id=${eventId}`.pipe(
      Effect.map((rows) => rows.length === 1),
    );
  return { record, list, read, acknowledge, current, received, remote: remoteQuestions(sql) };
});
