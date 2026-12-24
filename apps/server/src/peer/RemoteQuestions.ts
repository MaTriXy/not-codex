import type { EnvironmentId, EventId, ThreadId, ProviderInstanceId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
export function remoteQuestions(sql: SqlClient.SqlClient) {
  // Run in the same transaction that accepts a leased status reply. A
  // repeated poll preserves the local handle and its delivery state.
  const reconcile = Effect.fn("RemoteQuestions.reconcile")(function* (
    task: string,
    ids: readonly EventId[],
  ) {
    yield* sql`DELETE FROM peer_outgoing_questions WHERE task_id=${task} ${ids.length ? sql`AND remote_id NOT IN ${sql.in(ids)}` : sql``}`;
    if (ids.length)
      yield* sql`INSERT OR IGNORE INTO peer_outgoing_questions(task_id,question_id,remote_id)
      SELECT ${task},'remote-question-'||lower(hex(randomblob(16))),value FROM json_each(${yield* encodeIds(ids)})`;
  });
  const list = (id: string, unreadOnly = false) =>
    sql<{ id: EventId }>`SELECT question_id AS id FROM peer_live_outgoing_questions
    WHERE task_id=${id} AND (can_notify OR ${Number(!unreadOnly)}) ORDER BY question_id`.pipe(
      Effect.map((rows) => rows.map((r) => r.id)),
    );
  const lookup = (
    parent: ThreadId,
    instance: ProviderInstanceId,
    child: ThreadId,
    environment?: EnvironmentId,
    requestId?: EventId,
  ) =>
    sql<{
      id: EventId;
      remoteId: EventId;
      taskId: string;
      secret: string;
      environment: EnvironmentId;
    }>`
      SELECT question_id AS id,remote_id AS remoteId, task_id AS taskId,secret_name AS secret,environment_id AS environment
      FROM peer_live_outgoing_questions
      WHERE parent_thread_id=${parent} AND provider_instance_id=${instance} AND child_thread_id=${child}
      ${environment ? sql`AND environment_id=${environment}` : sql``}
      ${requestId ? sql`AND question_id=${requestId}` : sql``} ORDER BY question_id`;
  const acknowledge = (ids: readonly EventId[], waiting = false) =>
    ids.length
      ? sql`UPDATE peer_outgoing_questions SET delivery=${waiting ? "wait" : "sent"} WHERE question_id IN ${sql.in(ids)} AND delivery!='sent'`.pipe(
          Effect.asVoid,
        )
      : Effect.void;
  // Discard a concurrent poll that started before the answer. Recheck now
  // so a failed provider response can bring the question back.
  const answered = (taskId: string, id: EventId) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM peer_outgoing_questions WHERE task_id=${taskId} AND question_id=${id}`;
        yield* sql`UPDATE peer_outgoing_tasks SET lease_until=0,next_check=0 WHERE task_id=${taskId} AND finished=0`;
      }),
    );
  return { reconcile, list, lookup, acknowledge, answered };
}
