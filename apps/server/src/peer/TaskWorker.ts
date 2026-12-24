import type { ThreadId, RunId } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { forkParked } from "../serverActivation.ts";
import { makeRemoteDelegation } from "./RemoteDelegation.ts";
import { eligibleGrant } from "./TaskGrant.ts";
import { stopIncoming } from "./IncomingTasks.ts";

export const makeIncomingStops = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const sql = yield* SqlClient.SqlClient;
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const stops = yield* sql<{ threadId: ThreadId; runId: RunId; status: string }>`
 SELECT DISTINCT i.thread_id AS threadId,i.run_id AS runId,r.status FROM peer_received_tasks i
 CROSS JOIN orchestration_v2_projection_runs r ON r.thread_id=i.thread_id AND r.run_id=i.run_id
 LEFT JOIN projection_thread_sessions s ON s.thread_id=i.thread_id
 WHERE i.detached=0 AND i.live_owner_task IS NULL AND (r.status IN ('preparing','queued') OR (r.status='running' AND s.active_turn_id IS NOT NULL))
 AND (EXISTS(SELECT 1 FROM peer_task_stops x WHERE x.client_id=i.client_id AND x.task_id=i.task_id)
 OR NOT EXISTS(SELECT 1 ${eligibleGrant(sql, now)} AND c.id=i.client_id))
 AND NOT EXISTS(SELECT 1 FROM orchestration_events e WHERE e.command_id='peer-cancel-'||i.run_id) ORDER BY r.status='queued' DESC`;
    for (const row of stops)
      yield* stopIncoming(engine, row.threadId, row.runId, row.status === "queued").pipe(
        Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void),
      );
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const remote = yield* makeRemoteDelegation;
    const stop = yield* makeIncomingStops;
    // A sleeping destination must not delay local revocation.
    for (const work of [stop, remote.sweep]) {
      yield* forkParked(
        Effect.forever(
          work.pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              () => Effect.logWarning("Could not reconcile linked tasks."),
            ),
            Effect.andThen(Effect.sleep("2 seconds")),
          ),
        ),
      );
    }
  }),
);
