import {
  CheckpointId,
  CheckpointScopeId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileTotals,
  type ThreadId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { toPersistenceDecodeError } from "../persistence/Errors.ts";

// The turn projection already owns checkpoint replacement and rollback.
// Resolve the page inside the run history transaction so a late provider
// acknowledgement or rewind cannot leave behind a stale checkpoint link.
const MAX_WIRE_CHECKPOINT_FILES = 200;
const checkpointId = (threadId: ThreadId, turnId: string) =>
  CheckpointId.make(`checkpoint:${threadId.length}:${threadId}:${turnId}`);
const decodeCheckpoint = Schema.decodeUnknownEffect(
  OrchestrationV2Checkpoint.mapFields((fields) => ({
    ...fields,
    files: Schema.fromJsonString(fields.files),
    filesTotal: Schema.optionalKey(Schema.fromJsonString(OrchestrationV2CheckpointFileTotals)),
  })),
);

export const makeCheckpointProjection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("CheckpointProjection.forRunPage")(function* (
    threadId: ThreadId,
    afterOrdinal: number,
    throughOrdinal: number,
  ) {
    if (throughOrdinal <= afterOrdinal) return [];
    // Join the preceding checkpoint by its Git snapshot ordinal, including
    // across page boundaries. A run may have no snapshot or may be rolled back.
    const rows = yield* sql<{
      turnId: string;
      parentTurnId: string | null;
      filesTotal: string | null;
    }>`
      SELECT t.turn_id AS "turnId", parent.turn_id AS "parentTurnId",
        r.run_id AS "runId", r.ordinal AS "appRunOrdinal", a.root_node_id AS "nodeId",
        t.checkpoint_turn_count AS "ordinalWithinScope", t.checkpoint_ref AS ref,
        t.checkpoint_status AS status, t.completed_at AS "capturedAt",
        CASE WHEN json_array_length(t.checkpoint_files_json) > ${MAX_WIRE_CHECKPOINT_FILES}
          THEN (SELECT json_group_array(json(value)) FROM
            (SELECT value FROM json_each(t.checkpoint_files_json) LIMIT ${MAX_WIRE_CHECKPOINT_FILES}))
          ELSE t.checkpoint_files_json END AS files,
        CASE WHEN json_array_length(t.checkpoint_files_json) > ${MAX_WIRE_CHECKPOINT_FILES}
          THEN (SELECT json_object('count',count(*),'additions',sum(json_extract(value,'$.additions')),
            'deletions',sum(json_extract(value,'$.deletions'))) FROM json_each(t.checkpoint_files_json))
          END AS "filesTotal"
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id
      JOIN projection_turns t ON t.thread_id=r.thread_id AND t.turn_id=a.provider_turn_id
      LEFT JOIN projection_turns parent ON parent.thread_id=t.thread_id
        AND parent.checkpoint_turn_count=t.checkpoint_turn_count-1
      WHERE r.thread_id=${threadId} AND r.ordinal>${afterOrdinal} AND r.ordinal<=${throughOrdinal}
        AND r.status!='rolled_back' AND a.status!='superseded'
        AND t.checkpoint_turn_count IS NOT NULL AND t.completed_at IS NOT NULL
      ORDER BY r.ordinal,a.attempt_ordinal`;
    return yield* Effect.forEach(rows, ({ turnId, parentTurnId, filesTotal, ...checkpoint }) =>
      decodeCheckpoint({
        ...checkpoint,
        threadId,
        scopeId: CheckpointScopeId.make(`thread:${threadId}`),
        id: checkpointId(threadId, turnId),
        parentCheckpointId: parentTurnId === null ? null : checkpointId(threadId, parentTurnId),
        ...(filesTotal === null ? {} : { filesTotal }),
      }),
    ).pipe(Effect.mapError(toPersistenceDecodeError("CheckpointProjection.forRunPage")));
  });
});
