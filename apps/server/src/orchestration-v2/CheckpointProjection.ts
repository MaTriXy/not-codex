import {
  CheckpointId,
  ProviderThreadId,
  OrchestrationCheckpointWorkspace,
  type OrchestrationV2CheckpointScope,
  CheckpointScopeId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileTotals,
  type ThreadId,
} from "@notcodex/contracts";
import { filesByRepository } from "./CheckpointWorkspace.ts";
import * as Encoding from "effect/Encoding";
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
const decodeWorkspace = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationCheckpointWorkspace),
);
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
    if (throughOrdinal <= afterOrdinal) return { checkpoints: [], checkpointScopes: [] };
    // Join the preceding checkpoint by its Git snapshot ordinal, including
    // across page boundaries. A run may have no snapshot or may be rolled back.
    const rows = yield* sql<{
      workspace: string | null;
      parentWorkspace: string | null;
      providerThreadId: string;
      turnId: string;
      parentTurnId: string | null;
      filesTotal: string | null;
    }>`
      SELECT t.turn_id AS "turnId", parent.turn_id AS "parentTurnId",
        a.provider_thread_id AS "providerThreadId", t.checkpoint_workspace_json AS workspace,
        parent.checkpoint_workspace_json AS "parentWorkspace",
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
    const checkpoints: OrchestrationV2Checkpoint[] = [];
    const scopes = new Map<CheckpointScopeId, OrchestrationV2CheckpointScope>();
    const rootId = CheckpointScopeId.make(`thread:${threadId}`);
    const invalid = toPersistenceDecodeError("CheckpointProjection.forRunPage");
    for (const {
      turnId,
      parentTurnId,
      filesTotal,
      workspace,
      parentWorkspace,
      providerThreadId,
      ...checkpoint
    } of rows) {
      const root = yield* decodeCheckpoint({
        ...checkpoint,
        threadId,
        scopeId: rootId,
        id: checkpointId(threadId, turnId),
        parentCheckpointId: parentTurnId === null ? null : checkpointId(threadId, parentTurnId),
        ...(filesTotal === null ? {} : { filesTotal }),
      }).pipe(Effect.mapError(invalid));
      checkpoints.push(root);
      if (workspace === null) continue;
      const current = yield* decodeWorkspace(workspace).pipe(Effect.mapError(invalid));
      const rootScope: OrchestrationV2CheckpointScope = {
        id: rootId,
        threadId,
        runId: root.runId,
        nodeId: root.nodeId,
        providerThreadId: ProviderThreadId.make(providerThreadId),
        parentScopeId: null,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: current.cwd,
        createdAt: root.capturedAt,
      };
      scopes.set(rootId, rootScope);
      if (!current.repositories.length) continue;
      const previous =
        parentWorkspace === null
          ? null
          : yield* decodeWorkspace(parentWorkspace).pipe(Effect.mapError(invalid));
      const preceding = new Set(previous?.repositories.map((repo) => repo.path));
      // Keep the original root's aggregate and share its bounded file window.
      const groups = filesByRepository(current.repositories, root.files);
      for (const repository of current.repositories) {
        const key = Encoding.encodeBase64Url(repository.path);
        const scopeId = CheckpointScopeId.make(`repository:${threadId.length}:${threadId}:${key}`);
        scopes.set(scopeId, {
          ...rootScope,
          id: scopeId,
          parentScopeId: rootId,
          kind: "manual",
          ordinalWithinParent: 1,
          advancesAppRunCount: false,
          cwd: repository.cwd,
          repositoryPath: repository.path,
          label: repository.path.slice(repository.path.lastIndexOf("/") + 1),
        });
        const files = groups.get(repository.path) ?? [];
        const forChild = (id: CheckpointId) => CheckpointId.make(`repository:${key}:${id}`);
        checkpoints.push({
          ...root,
          scopeId,
          id: forChild(root.id),
          parentCheckpointId:
            root.parentCheckpointId && preceding.has(repository.path)
              ? forChild(root.parentCheckpointId)
              : null,
          files,
          filesTotal: repository.filesTotal,
        });
      }
    }
    return { checkpoints, checkpointScopes: Array.from(scopes.values()) };
  });
});
