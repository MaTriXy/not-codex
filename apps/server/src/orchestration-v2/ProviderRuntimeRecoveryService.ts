import type { OrchestrationEvent } from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { makeEffectOutbox } from "./EffectOutbox.ts";

export const makeProviderRuntimeRecovery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const outbox = yield* makeEffectOutbox;

  // Already claimed sends can have an external outcome even without a local
  // acknowledgment. Only close the local attempt when its provider is gone.
  const interruptOrphans = Effect.fn("ProviderRuntimeRecovery.interruptOrphans")(function* (
    through: number,
  ) {
    const active = yield* sql<{ thread_id: string; run_id: string }>`
      SELECT r.thread_id,r.run_id FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id
      WHERE r.status IN ('starting','running') AND e.event_sequence<=${through}`;
    if (!active.length) return;
    const live = new Set<string>(
      (yield* providerService.listSessions()).map((session) => session.threadId),
    );
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const row of active) {
      if (live.has(row.thread_id)) continue;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* outbox.runs.settle(row.run_id, "interrupted", now);
          yield* sql`UPDATE orchestration_v2_effect_outbox
          SET status='failed',last_error='Provider disconnected before acknowledging the send. Delivery is unknown.',
          updated_at=${now},completed_at=${now}
          WHERE effect_id=${row.run_id} AND status='running'`;
        }),
      );
    }
  });

  const recover = <R>(
    through: number,
    processEvent: (event: OrchestrationEvent) => Effect.Effect<void, never, R>,
  ) => {
    const recoverPending = Effect.gen(function* () {
      let cursor = 0;
      while (cursor < through) {
        const pending = yield* outbox.pending(cursor, through).pipe(Effect.retry({ times: 2 }));
        if (pending.length === 0) break;
        for (const row of pending) {
          cursor = row.event_sequence;
          const event = yield* Stream.runHead(orchestrationEngine.readEvents(cursor - 1, 1)).pipe(
            Effect.retry({ times: 2 }),
            Effect.catch((error) =>
              Effect.logError("Failed to load committed provider event", {
                sequence: row.event_sequence,
                error,
              }).pipe(Effect.as(Option.none())),
            ),
          );
          if (
            Option.isSome(event) &&
            event.value.eventId === row.effect_id &&
            event.value.type === "thread.turn-start-requested"
          ) {
            yield* processEvent(event.value);
          } else {
            yield* Effect.logError("Missing committed event for provider effect", {
              sequence: cursor,
            });
          }
        }
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.logError("Could not recover pending provider effects", { error }),
      ),
    );

    return interruptOrphans(through).pipe(
      Effect.catch((error) =>
        Effect.logError("Could not reconcile interrupted provider runs", { error }),
      ),
      Effect.andThen(recoverPending),
    );
  };
  return { recover };
});
