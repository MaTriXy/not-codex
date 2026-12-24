import type { ExecutionEnvironmentDescriptor } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { PreparedConnection } from "../connection/model.ts";
import type { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";

export function sameSnapshotSource(
  planned: ExecutionEnvironmentDescriptor | undefined,
  live: ExecutionEnvironmentDescriptor | undefined,
) {
  return (
    planned !== undefined &&
    live !== undefined &&
    planned.environmentId === live.environmentId &&
    planned.serverVersion === live.serverVersion &&
    planned.databaseMigration !== undefined &&
    planned.databaseMigration === live.databaseMigration
  );
}

// Start at most one HTTP read for each prepared connection. Only the verified
// session may claim its result. The reader never writes application state.
export const makePreparedSnapshot = Effect.fn("makePreparedSnapshot")(function* <A>(
  supervisor: EnvironmentSupervisor["Service"],
  shouldStart: (prepared: PreparedConnection) => Effect.Effect<boolean>,
  load: (prepared: PreparedConnection) => Effect.Effect<Option.Option<A>>,
) {
  const scope = yield* Effect.scope;
  const pending = yield* Ref.make<
    | {
        readonly prepared: PreparedConnection;
        readonly fiber: Fiber.Fiber<Option.Option<A>>;
      }
    | undefined
  >(undefined);
  yield* SubscriptionRef.changes(supervisor.prepared).pipe(
    Stream.mapEffect(() => SubscriptionRef.get(supervisor.prepared)),
    Stream.changesWith((a, b) => Option.getOrNull(a) === Option.getOrNull(b)),
    Stream.runForEach((value) =>
      Effect.gen(function* () {
        const previous = yield* Ref.getAndSet(pending, undefined);
        if (previous) yield* Fiber.interrupt(previous.fiber);
        if (Option.isNone(value)) return;
        const prepared = value.value;
        if (
          prepared.environmentId !== supervisor.target.environmentId ||
          prepared.descriptor?.environmentId !== prepared.environmentId ||
          prepared.descriptor.databaseMigration === undefined ||
          !(yield* shouldStart(prepared)) ||
          Option.isSome(yield* SubscriptionRef.get(supervisor.session)) ||
          Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared)) !== prepared
        )
          return;
        const fiber = yield* load(prepared).pipe(Effect.forkIn(scope));
        yield* Ref.set(pending, { prepared, fiber });
      }),
    ),
    Effect.forkScoped,
  );

  // Undefined means no usable attempt. None means HTTP already failed or
  // outlasted the ready socket's grace period. In that case use the socket.
  return Effect.fn("claimPreparedSnapshot")(function* (
    prepared: PreparedConnection,
    session: RpcSession,
    canResume = false,
  ) {
    const active = yield* Ref.getAndSet(pending, undefined);
    if (!active) return;
    return yield* Effect.gen(function* () {
      if (
        active.prepared !== prepared ||
        !sameSnapshotSource(prepared.descriptor, session.environment)
      )
        return;
      if (canResume && active.fiber.pollUnsafe() === undefined) return Option.none<A>();
      const result = yield* Fiber.await(active.fiber).pipe(Effect.timeoutOption("30 millis"));
      if (Option.isSome(result) && Exit.isSuccess(result.value)) return result.value.value;
      return Option.none<A>();
    }).pipe(Effect.ensuring(Fiber.interrupt(active.fiber)));
  });
});
