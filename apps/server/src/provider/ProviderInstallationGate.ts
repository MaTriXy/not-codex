import type { ProviderInstanceId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

const capacity = Number.MAX_SAFE_INTEGER;

const hold = (lock: Semaphore.Semaphore, permits: number) =>
  Effect.acquireRelease(lock.take(permits), () => lock.release(permits), { interruptible: true });

/** One gate per server. RPC connections must share it with session launches and recovery. */
export function makeProviderInstallationGate(
  releaseIdle: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>,
  waitForInstallation?: (id: ProviderInstanceId) => Effect.Effect<void>,
) {
  const locks = new Map<
    ProviderInstanceId,
    { admission: Semaphore.Semaphore; users: Semaphore.Semaphore }
  >();
  const forInstance = (id: ProviderInstanceId) => {
    const existing = locks.get(id);
    if (existing) return existing;
    const lock = { admission: Semaphore.makeUnsafe(1), users: Semaphore.makeUnsafe(capacity) };
    locks.set(id, lock);
    return lock;
  };

  const enter = Effect.fn("ProviderInstallationGate.enter")(function* (id: ProviderInstanceId) {
    // Wait outside the local lock so an update here can still drain its own sessions.
    if (waitForInstallation) yield* waitForInstallation(id);
    const lock = forInstance(id);
    // Stop small requests from overtaking a waiting installer.
    yield* lock.admission.withPermit(hold(lock.users, 1));
  });

  const update = <A, E, R>(ids: readonly ProviderInstanceId[], install: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const ordered = Array.from(new Set(ids)).sort();
        const drain = Effect.gen(function* () {
          for (const id of ordered) {
            const lock = forInstance(id);
            yield* hold(lock.admission, 1);
            yield* hold(lock.users, capacity);
          }
          while (true) {
            const idle = yield* Effect.forEach(ordered, releaseIdle, { concurrency: "unbounded" });
            if (idle.every(Boolean)) return;
            yield* Effect.sleep("100 millis");
          }
        });
        // The deadline applies only before the installer starts writing files.
        if (Option.isNone(yield* drain.pipe(Effect.timeoutOption("5 seconds"))))
          return Option.none<A>();
        return Option.some(yield* install);
      }),
    );

  return { enter, update };
}

export type ProviderInstallationGate = ReturnType<typeof makeProviderInstallationGate>;
