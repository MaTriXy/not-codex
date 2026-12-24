import { describe, it, assert } from "@effect/vitest";
import { ProviderInstanceId } from "@notcodex/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { makeProviderInstallationGate } from "./ProviderInstallationGate.ts";

const work = ProviderInstanceId.make("work");
const personal = ProviderInstanceId.make("personal");

describe("provider installation gate", () => {
  it.effect("keeps a new launch out until the installer exits, even after the drain deadline", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const done = yield* Deferred.make<void>();
      const gate = makeProviderInstallationGate(() => Effect.succeed(true));
      const update = yield* gate
        .update(
          [work, personal, work],
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(done);
            return "updated";
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      let launched = false;
      const reader = yield* gate.enter(personal).pipe(
        Effect.andThen(
          Effect.sync(() => {
            launched = true;
          }),
        ),
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("8 seconds");
      assert.isFalse(launched);
      yield* Deferred.succeed(done, undefined);
      assert.deepEqual(yield* Fiber.join(update), Option.some("updated"));
      yield* Fiber.join(reader);
      assert.isTrue(launched);
    }),
  );
  it.effect("times out behind an in-flight launch and releases all locks on cancellation", () =>
    Effect.gen(function* () {
      const gate = makeProviderInstallationGate(() => Effect.succeed(true));
      const ready = yield* Deferred.make<void>();
      const launch = yield* gate
        .enter(work)
        .pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
          Effect.andThen(Effect.never),
          Effect.scoped,
          Effect.forkScoped,
        );
      yield* Deferred.await(ready);
      const update = gate.update([work, personal], Effect.succeed("done"));
      const first = yield* update.pipe(Effect.forkScoped);
      yield* TestClock.adjust("6 seconds");
      assert.deepEqual(yield* Fiber.join(first), Option.none());
      const cancelled = yield* update.pipe(Effect.forkScoped);
      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(cancelled);
      yield* Fiber.interrupt(launch);
      assert.deepEqual(yield* update, Option.some("done"));
    }),
  );
});
