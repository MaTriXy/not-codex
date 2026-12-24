import * as DateTime from "effect/DateTime";
import { CommandId, type ThreadId } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { forkParked } from "../serverActivation.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeThreadOrganization } from "./ThreadOrganization.ts";
import { checkAutoSettlement } from "./ThreadSettlementPolicy.ts";

const pageSize = 64;

export const makeThreadSettlementService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const projection = yield* ProjectionSnapshotQuery;
  const config = yield* ServerSettingsService;
  const crypto = yield* Crypto.Crypto;
  const {
    organize,
    sweepPending,
    pending: closeRequests,
    hasPending,
  } = yield* makeThreadOrganization;
  const automaticSettlement = config.getSettings.pipe(
    Effect.map((settings) => settings.threadSettlement),
    Effect.catch((error) =>
      Effect.logWarning("Could not read automatic settlement settings", error).pipe(
        Effect.as(undefined),
      ),
    ),
  );

  const sweep = Effect.gen(function* () {
    const settings = yield* automaticSettlement;
    if (!settings) return;
    const now = yield* Clock.currentTimeMillis;
    const cutoff =
      settings.afterDays === null
        ? null
        : DateTime.formatIso(DateTime.makeUnsafe(now - settings.afterDays * 86_400_000));
    // This query only shortlists IDs. The command worker checks the live shell,
    // runs, settings, background work and pending requests again before writing.
    let cursor = "";
    while (true) {
      const rows = yield* sql<{ id: ThreadId }>`
        SELECT t.thread_id AS id FROM projection_threads t
        JOIN projection_projects p ON p.project_id=t.project_id AND p.deleted_at IS NULL
        LEFT JOIN projection_thread_sessions s ON s.thread_id=t.thread_id
        LEFT JOIN projection_turns r ON r.thread_id=t.thread_id AND r.turn_id=t.latest_turn_id
        WHERE t.thread_id > ${cursor} AND t.deleted_at IS NULL AND t.archived_at IS NULL
          AND t.settled_at IS NULL AND t.settled_override IS NOT 'settled' AND t.pinned_at IS NULL
          AND (t.settled_override IS NOT 'active' OR t.snoozed_until > ${DateTime.formatIso(DateTime.makeUnsafe(now))})
          AND t.pending_approval_count=0 AND t.pending_user_input_count=0
          AND (s.status IS NULL OR s.status NOT IN ('starting','running'))
          AND (instr(t.linked_pull_request_json, '"terminalAt"') > 0
            OR instr(t.additional_pull_requests_json, '"terminalAt"') > 0
            OR instr(t.pull_request_discovery_json, '"terminalAt"') > 0
            OR max(t.created_at,coalesce(t.latest_user_message_at,''),coalesce(r.requested_at,''),
              coalesce(r.started_at,''),coalesce(r.completed_at,''),coalesce(t.snoozed_until,'')) < ${cutoff})
        ORDER BY t.thread_id LIMIT ${pageSize}`;
      for (const { id } of rows) {
        cursor = id;
        yield* Effect.gen(function* () {
          const current = yield* projection.getThreadShellById(id);
          if (
            Option.isNone(current) ||
            !(yield* checkAutoSettlement(sql, current.value, settings, now))
          )
            return;
          const commandId = CommandId.make("server:auto-settle:" + (yield* crypto.randomUUIDv4));
          yield* engine.dispatch(
            { type: "thread.settle", threadId: id, commandId },
            { automaticSettlement },
          );
          if (current.value.session && current.value.session.status !== "stopped") {
            yield* engine.dispatch({
              type: "thread.session.stop",
              threadId: id,
              commandId: CommandId.make("session-stop-for-settle:" + commandId),
              createdAt: DateTime.formatIso(yield* DateTime.now),
              onlyIfSettled: true,
            });
          }
        }).pipe(
          Effect.catch((error) => Effect.logDebug("Skipped automatic settlement", id, error)),
        );
      }
      if (rows.length < pageSize) return;
      yield* Effect.yieldNow;
    }
  });

  const start = Effect.fn("ThreadSettlementService.start")(function* () {
    // At most one extra sweep for a burst of PR snapshots or settings changes.
    const pending = yield* Queue.dropping<void>(1);
    const schedule = Queue.offer(pending, undefined);
    const events = yield* engine.subscribeDomainEvents;
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          const retry = yield* sweepPending.pipe(
            Effect.as(false),
            Effect.catch((error) =>
              Effect.logWarning("Could not check pending thread actions", error).pipe(
                Effect.as(true),
              ),
            ),
          );
          const wake = Queue.take(closeRequests);
          if (retry || hasPending()) yield* wake.pipe(Effect.timeoutOption("1 minute"));
          else yield* wake;
          yield* Effect.sleep("100 millis");
        }),
      ),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        if (
          (event.type === "thread.session-set" ||
            event.type === "thread.unsettled" ||
            event.type === "thread.archived" ||
            event.type === "thread.deleted" ||
            event.type === "thread.turn-interrupt-requested" ||
            event.type === "thread.pinned" ||
            event.type === "thread.session-stop-requested") &&
          hasPending(event.payload.threadId)
        )
          return Queue.offer(closeRequests, undefined);
        return event.type === "thread.meta-updated" &&
          (event.payload.linkedPullRequest !== undefined ||
            event.payload.additionalPullRequests !== undefined ||
            event.payload.pullRequestDiscovery !== undefined)
          ? schedule
          : Effect.void;
      }),
    );
    yield* forkParked(Stream.runForEach(config.streamChanges, () => schedule));
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          yield* sweep.pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.logWarning("Automatic settlement sweep failed", cause),
            ),
          );
          yield* Queue.take(pending).pipe(Effect.timeoutOption("1 minute"));
          yield* Effect.sleep("500 millis");
        }),
      ),
    );
  });
  return { start, sweep, organize, sweepPending };
});

export class ThreadSettlementService extends Context.Service<
  ThreadSettlementService,
  Pick<Effect.Success<typeof makeThreadSettlementService>, "start" | "organize">
>()("notcodex/orchestration-v2/ThreadSettlementService") {}
export const layer = Layer.effect(ThreadSettlementService, makeThreadSettlementService);
