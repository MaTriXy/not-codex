import {
  EventId,
  OrchestrationV2Handoff,
  type ModelSelection,
  type OrchestrationThreadActivity,
  type ProviderInstanceId,
  type ThreadId,
  type TurnId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

type Endpoint = OrchestrationV2Handoff["to"];
const modelKey = Schema.encodeSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);
const encodePositions = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.Number)));
const decodeHandoff = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestrationV2Handoff));

// Include only the exchanges actually sent. Native resumes can skip much of
// the selected history. A frozen fork prefix has no local source attempt.
export const describeHandoff = Effect.fn("HandoffDisplay.describe")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  target: ModelSelection,
  positions: readonly number[],
) {
  // Keep the small list of positions first. SQLite otherwise starts from
  // every attempt in the thread before it checks the history limit.
  const rows = yield* sql<{ instanceId: ProviderInstanceId; model: string | null }>`
    SELECT a.provider_instance_id AS instanceId, coalesce(json_extract(a.payload_json,'$.model'),
      CASE WHEN r.provider_instance_id=a.provider_instance_id
        AND json_extract(r.payload_json,'$.userMessageId')=t.pending_message_id
        THEN json_extract(r.payload_json,'$.modelSelection.model') END) AS model
    FROM json_each(${encodePositions(positions)}) selected
    CROSS JOIN projection_turns t ON t.row_id=selected.value AND t.thread_id=${threadId}
    CROSS JOIN orchestration_v2_projection_run_attempts a
      ON a.thread_id=t.thread_id AND a.provider_turn_id=t.turn_id AND a.status!='pending'
    JOIN orchestration_v2_projection_runs r ON r.run_id=a.run_id AND r.thread_id=a.thread_id
    WHERE (json_extract(a.payload_json,'$.userMessageId')=t.pending_message_id
        OR (json_extract(a.payload_json,'$.userMessageId') IS NULL AND json_extract(r.payload_json,'$.userMessageId')=t.pending_message_id)
        OR (t.pending_message_id IS NULL AND json_type(r.payload_json,'$.backgroundWake')='object'))
    ORDER BY t.row_id`;
  const sources = new Map<string, Endpoint>();
  for (const { instanceId, model } of rows) {
    if (!model) continue;
    const key = modelKey([instanceId, model]);
    // Reinsert repeated models so the most recent source is next to the destination.
    sources.delete(key);
    sources.set(key, { instanceId, model });
  }
  return {
    from: Array.from(sources.values()),
    to: { instanceId: target.instanceId, model: target.model },
    exchangeCount: positions.length,
  } satisfies OrchestrationV2Handoff;
});

export function handoffLabel(handoff: OrchestrationV2Handoff) {
  const { from, to, exchangeCount } = handoff;
  const last = from.at(-1);
  const label = (entry: Endpoint) =>
    last?.model === to.model && last.instanceId !== to.instanceId
      ? entry.model + " (" + entry.instanceId + ")"
      : entry.model;
  const summary = "Context handoff · " + (last ? label(last) + " → " : "") + label(to);
  const route = [...from, to].map((item) => item.model + " (" + item.instanceId + ")").join(" → ");
  const detail =
    (exchangeCount === 1 ? "1 exchange" : exchangeCount + " exchanges") + " · " + route;
  return { summary, detail };
}

// The runtime can report completion before the start acknowledgement. Both
// paths publish the same activity ID in the session event transaction.
export const handoffActivity = Effect.fn("HandoffDisplay.activity")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  instanceId: ProviderInstanceId,
  turnId: TurnId,
  createdAt: string,
) {
  const [row] = yield* sql<{ id: string; data: string }>`
    SELECT 'context-handoff:'||a.attempt_id AS id,json_extract(a.payload_json,'$.handoff') AS data
    FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    WHERE r.thread_id=${threadId} AND r.status IN ('starting','running')
      AND a.provider_instance_id=${instanceId} AND a.thread_id=r.thread_id AND a.run_id=r.run_id
      AND (a.provider_turn_id=${turnId} OR (a.status='pending' AND a.provider_turn_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM projection_turns t WHERE t.thread_id=a.thread_id AND t.turn_id=${turnId})))
      AND json_type(a.payload_json,'$.handoff')='object'
      AND NOT EXISTS(SELECT 1 FROM orchestration_events e WHERE e.event_id='context-handoff:'||a.attempt_id)
    LIMIT 1`;
  if (!row) return;
  const parsed = decodeHandoff(row.data);
  if (Option.isNone(parsed)) return;
  const { summary, detail } = handoffLabel(parsed.value);
  return {
    id: EventId.make(row.id),
    tone: "info",
    kind: "context.handoff",
    summary,
    payload: { ...parsed.value, detail },
    turnId,
    createdAt,
  } satisfies OrchestrationThreadActivity;
});
