import { parkQuestions } from "./RecoveredQuestions.ts";
import { restartFailureActivity } from "./ActiveRestart.ts";
import { unconfirmedSteerActivity } from "./ActiveSteering.ts";
import {
  CommandId,
  EventId,
  type MessageId,
  type TurnId,
  type OrchestrationEvent,
  type ThreadId,
} from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { nativeThreadIdForSession } from "./ProviderAttemptIdentity.ts";
import { runIdForTurn } from "./QueuedRunOrder.ts";
import { makeEffectOutbox } from "./EffectOutbox.ts";

export const makeProviderRuntimeRecovery = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const providerService = yield* ProviderService;
  const outbox = yield* makeEffectOutbox;

  // A claimed steer can reach the provider before its RPC reply reaches us. Only
  // replay the notice. Its stable receipt covers a crash between dispatch
  // and retiring the outbox row. Completed recovery already owns unread rows.
  const reconcileSteers = Effect.fn("ProviderRuntimeRecovery.reconcileSteers")(function* (
    through: number,
  ) {
    const claimed = yield* sql<{
      id: string;
      threadId: ThreadId;
      messageId: MessageId | null;
      turnId: TurnId | null;
    }>`SELECT e.effect_id AS id,e.thread_id AS "threadId",m.message_id AS "messageId",m.turn_id AS "turnId"
      FROM orchestration_v2_effect_outbox e
      LEFT JOIN projection_threads t ON t.thread_id=e.thread_id AND t.deleted_at IS NULL
      LEFT JOIN projection_thread_messages m ON m.thread_id=t.thread_id AND m.role='user'
        AND m.message_id=json_extract(e.payload_json,'$.messageId')
        AND m.turn_id=json_extract(e.payload_json,'$.turnId')
        AND json_extract(e.payload_json,'$.unread') IS NULL
      WHERE e.status='running' AND e.effect_type='provider-turn.steer' AND e.event_sequence<=${through}
      ORDER BY e.event_sequence`;
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    for (const { id, threadId, messageId, turnId } of claimed) {
      if (messageId && turnId) {
        const delivered = yield* orchestrationEngine
          .dispatch({
            type: "thread.activity.append",
            threadId,
            createdAt,
            commandId: CommandId.make("interrupted-steer:" + id),
            activity: unconfirmedSteerActivity({
              id: EventId.make(id + "-interrupted-notice"),
              messageId,
              turnId,
              createdAt,
              reason: "restart",
            }),
          })
          .pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logWarning("Could not report interrupted steering", { threadId, error }).pipe(
                Effect.as(false),
              ),
            ),
          );
        if (!delivered) continue;
      }
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status='failed',last_error='Steering delivery unknown after restart.',
        updated_at=${createdAt},completed_at=${createdAt} WHERE effect_id=${id} AND status='running' AND effect_type='provider-turn.steer'`;
    }
  });

  // An interrupt may have been delivered before shutdown. Do not issue
  // another interrupt or start the replacement without a confirmed end.
  const reconcileRestarts = Effect.fn("ProviderRuntimeRecovery.reconcileRestarts")(function* (
    through: number,
  ) {
    const claimed = yield* sql<{ id: EventId; threadId: ThreadId; messageId: MessageId | null }>`
      SELECT e.effect_id AS id,e.thread_id AS "threadId",m.message_id AS "messageId"
      FROM orchestration_v2_effect_outbox e
      JOIN orchestration_events source ON source.sequence=e.event_sequence
      LEFT JOIN projection_threads t ON t.thread_id=e.thread_id AND t.deleted_at IS NULL
      LEFT JOIN projection_thread_messages m ON m.thread_id=t.thread_id AND m.role='user'
        AND m.message_id=json_extract(source.payload_json,'$.messageId')
      WHERE e.status='running' AND e.effect_type='provider-turn.restart' AND e.event_sequence<=${through}`;
    const detail =
      "The server restarted during the interrupt. Check the conversation before resending.";
    for (const { id, threadId, messageId } of claimed) {
      if (messageId) {
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* orchestrationEngine.dispatch({
          type: "thread.activity.append",
          threadId,
          createdAt,
          commandId: CommandId.make("interrupted-restart:" + id),
          activity: restartFailureActivity(id, messageId, createdAt, detail),
        });
      }
      yield* outbox.restart.fail(id, detail);
    }
  });

  // A restarted adapter can reuse an app thread for a different native
  // conversation. A claimed send without an acknowledgement cannot be
  // attributed to a live turn. Retire it locally without stopping or resending.
  const interruptOrphans = Effect.fn("ProviderRuntimeRecovery.interruptOrphans")(function* (
    through: number,
  ) {
    const active = yield* sql<{
      thread_id: ThreadId;
      run_id: string;
      provider_instance_id: string;
      provider_turn_id: string | null;
      native_thread_id: string | null;
    }>`SELECT r.thread_id,r.run_id,r.provider_instance_id,a.provider_turn_id,
        json_extract(a.payload_json,'$.nativeThreadId') AS native_thread_id
      FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_effect_outbox e ON e.effect_id=r.run_id
      LEFT JOIN orchestration_v2_projection_run_attempts a
        ON a.attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
        AND a.run_id=r.run_id AND a.status='running'
      WHERE r.status IN ('starting','running') AND e.event_sequence<=${through}`;
    if (!active.length) return;
    const live = new Map(
      (yield* providerService.listSessions())
        .filter((session) => session.status === "running")
        .map((session) => [session.threadId, session]),
    );
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const row of active) {
      const session = live.get(row.thread_id);
      if (
        session &&
        session.providerInstanceId === row.provider_instance_id &&
        row.provider_turn_id !== null &&
        session.activeTurnId === row.provider_turn_id &&
        (row.native_thread_id === null ||
          nativeThreadIdForSession(session) === row.native_thread_id)
      )
        continue;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          // A follow-up addressed to a lost attempt must not silently become
          // the first prompt on a different session. Keep its queue resumable.
          if (
            (yield* sql`SELECT 1 FROM orchestration_v2_projection_runs
            WHERE thread_id=${row.thread_id} AND status='queued'
              AND json_extract(payload_json,'$.steerWhenReadyRunId')=${row.run_id}
            UNION ALL SELECT 1 FROM orchestration_v2_effect_outbox WHERE thread_id=${row.thread_id}
              AND effect_type='provider-turn.restart' AND status IN ('pending','running')
              AND json_extract(payload_json,'$.runId')=${row.run_id} LIMIT 1`).length
          )
            yield* outbox.setQueueHeld(row.thread_id, true);
          if (!session && (yield* parkQuestions(sql, row.thread_id, now)) === row.run_id) return;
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
            ((event.value.type === "thread.turn-start-requested" &&
              runIdForTurn(event.value) === row.effect_id) ||
              (event.value.type === "thread.message-sent" &&
                (event.value.payload.steerTargetRunId || event.value.payload.restart) &&
                event.value.eventId === row.effect_id))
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
      Effect.andThen(
        reconcileSteers(through).pipe(
          Effect.catch((error) =>
            Effect.logError("Could not recover interrupted steering", { error }),
          ),
        ),
      ),
      Effect.andThen(
        reconcileRestarts(through).pipe(
          Effect.catch((error) =>
            Effect.logError("Could not reconcile interrupted restarts", { error }),
          ),
        ),
      ),
      Effect.andThen(recoverPending),
    );
  };
  return { recover };
});
