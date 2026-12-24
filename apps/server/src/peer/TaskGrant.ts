import type { FollowUp } from "./FollowUp.ts";
import { type ProjectId, RuntimeMode } from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { allowedModes } from "../orchestration-v2/DelegationCatalog.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

export type PeerTaskStart = {
  readonly followUp?: FollowUp & { sourceTaskId: string };
  readonly clientId: string;
  readonly taskId: string;
  readonly fingerprint: string;
  readonly projectId: ProjectId;
  readonly root: string;
  readonly runtimeMode: RuntimeMode;
};
export const eligibleGrant = (sql: SqlClient.SqlClient, now: number) => sql`
 FROM peer_task_grants g JOIN peer_clients c ON c.id=g.client_id
 JOIN projection_projects p ON p.project_id=g.project_id
 WHERE c.expires_at>${now} AND p.deleted_at IS NULL
 AND p.workspace_root=g.workspace_root AND p.created_at=g.project_created_at`;

export const makeTaskGrant = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const allow = Effect.fn("PeerTask.allow")(function* (
    id: string,
    projectId: ProjectId,
    mode: RuntimeMode,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const [row] =
      yield* sql`INSERT INTO peer_task_grants(client_id,project_id,workspace_root,project_created_at,runtime_mode)
 SELECT c.id,p.project_id,p.workspace_root,p.created_at,${mode}
 FROM peer_clients c CROSS JOIN projection_projects p WHERE c.id=${id}
 AND c.expires_at>${now} AND c.access IN ${sql.in(RuntimeMode.literals.filter((max) => allowedModes(max, max).includes(mode)))}
 AND p.project_id=${projectId} AND p.deleted_at IS NULL
 ON CONFLICT(client_id) DO NOTHING RETURNING client_id`;
    return !!row;
  });
  const setHistory = Effect.fn("PeerTask.setHistory")(function* (
    id: string,
    projectId: ProjectId,
    enabled: boolean,
  ) {
    const now = yield* Clock.currentTimeMillis;
    // An administrator can turn sharing off even after a project moves.
    const [row] = yield* sql`UPDATE peer_task_grants SET share_history=${enabled ? 1 : 0}
      WHERE client_id=${id} AND project_id=${projectId}
      AND (${enabled ? 1 : 0}=0 OR EXISTS(SELECT 1 ${eligibleGrant(sql, now)}
        AND c.id=${id} AND c.access!='read-only' AND g.project_id=${projectId}))
      RETURNING client_id`;
    return !!row;
  });
  const read = Effect.fn("PeerTask.readGrant")(function* (id: string) {
    const [row] = yield* sql<{
      projectId: ProjectId;
      root: string;
      mode: RuntimeMode;
    }>`SELECT g.project_id AS projectId,g.workspace_root AS root,g.runtime_mode AS mode
 ${eligibleGrant(sql, yield* Clock.currentTimeMillis)} AND c.id=${id}`;
    return row;
  });
  const claim = Effect.fn("PeerTask.claim")(function* (
    start: PeerTaskStart,
    threadId: string,
    eventId: string,
  ) {
    const grant = yield* read(start.clientId);
    if (
      !grant ||
      (yield* sql`SELECT 1 FROM peer_task_stops WHERE client_id=${start.clientId} AND task_id=${start.taskId}`)
        .length > 0 ||
      grant.root !== start.root ||
      grant.projectId !== start.projectId ||
      !allowedModes(grant.mode, grant.mode).includes(start.runtimeMode)
    )
      return yield* new OrchestrationCommandInvariantError({
        commandType: "message.dispatch",
        detail: "The linked project or its permissions changed.",
      });
    const send = start.followUp;
    yield* sql`INSERT INTO peer_received_tasks(client_id,task_id,fingerprint,thread_id,run_id,message_id,delivery,receipt_event_id,live_owner_task)
 VALUES(${start.clientId},${start.taskId},${start.fingerprint},${threadId},${send?.live?.runId ?? eventId},${send?.messageId ?? null},${send?.delivery ?? null},${eventId},${send?.live?.taskId ?? null})`;
  });
  const projects = sql<{
    projectId: ProjectId;
    title: string;
  }>`SELECT project_id AS projectId,title FROM projection_projects WHERE deleted_at IS NULL ORDER BY title,project_id`;
  return { allow, setHistory, read, claim, projects };
});
