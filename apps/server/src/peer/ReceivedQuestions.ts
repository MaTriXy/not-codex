import type { ApprovalRequestId, EventId, ThreadId, OrchestrationEvent } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

export function receivedQuestions(sql: SqlClient.SqlClient) {
  const open = (
    thread: ThreadId,
    question: EventId,
    request: ApprovalRequestId,
    activity: EventId,
  ) => sql`
    INSERT INTO peer_received_questions(question_id,run_id,request_id,activity_id)
    SELECT ${question},i.run_id,${request},${activity} FROM peer_received_tasks i
    JOIN orchestration_v2_projection_runs r ON r.run_id=i.run_id AND r.thread_id=i.thread_id
    WHERE i.thread_id=${thread} AND i.live_owner_task IS NULL AND i.detached=0 AND r.status IN ('starting','running')
    ON CONFLICT(run_id,request_id) DO UPDATE SET question_id=excluded.question_id,
      activity_id=excluded.activity_id,answer_event_id=NULL WHERE activity_id<>excluded.activity_id`;
  const matching = (thread: ThreadId) =>
    sql`run_id IN (SELECT run_id FROM peer_received_tasks WHERE thread_id=${thread})`;
  const resolve = (thread: ThreadId, request: ApprovalRequestId, closed: boolean) =>
    closed
      ? sql`DELETE FROM peer_received_questions WHERE ${matching(thread)} AND request_id=${request}`
      : sql`UPDATE peer_received_questions SET answer_event_id=NULL WHERE ${matching(thread)} AND request_id=${request}`;
  const stop = (thread: ThreadId) =>
    sql`DELETE FROM peer_received_questions WHERE ${matching(thread)}`;
  const claim = Effect.fn("ReceivedQuestions.claim")(function* (
    event: Extract<OrchestrationEvent, { type: "thread.user-input-response-requested" }>,
  ) {
    const answer = event.metadata.peerAnswer;
    const { threadId, requestId } = event.payload;
    const match = sql`thread_id=${threadId} AND request_id=${requestId}`;
    const claimed = yield* sql`UPDATE peer_received_questions SET answer_event_id=${event.eventId}
      WHERE answer_event_id IS NULL AND question_id IN (
        SELECT question_id FROM peer_live_received_questions WHERE ${match}
        ${answer ? sql`AND task_id=${answer.taskId} AND client_id=${answer.clientId} AND question_id=${answer.questionId}` : sql``})
      RETURNING question_id`;
    if (
      !claimed.length &&
      (answer ||
        (yield* sql`SELECT 1 FROM peer_live_received_questions WHERE ${match} AND answer_event_id IS NOT NULL`)
          .length)
    )
      return yield* new OrchestrationCommandInvariantError({
        commandType: "thread.user-input.respond",
        detail: "This linked question is no longer pending.",
      });
  });
  const current = (id: EventId) =>
    sql`SELECT 1 FROM peer_live_received_questions WHERE answer_event_id=${id}`.pipe(
      Effect.map((rows) => rows.length === 1),
    );
  const list = (client: string, task: string) =>
    sql<{ id: EventId }>`SELECT question_id AS id FROM peer_live_received_questions
    WHERE client_id=${client} AND task_id=${task} AND answer_event_id IS NULL ORDER BY question_id`.pipe(
      Effect.map((rows) => rows.map((r) => r.id)),
    );
  const read = (client: string, task: string, thread: ThreadId, id: EventId) =>
    sql<{ payload: string }>`SELECT payload_json AS payload FROM peer_live_received_questions
    WHERE client_id=${client} AND task_id=${task} AND thread_id=${thread} AND question_id=${id} AND answer_event_id IS NULL`.pipe(
      Effect.map((rows) => rows[0]?.payload),
    );
  return { open, resolve, stop, claim, current, list, read };
}
