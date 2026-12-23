import type { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";

// Start each waiter immediately to retain FIFO order per thread. Take a global
// permit only after acquiring the thread, so a busy session cannot starve others.
export const makeThreadCommandExecutor = Effect.gen(function* () {
  const fibers = yield* FiberSet.make<void, never>();
  const capacity = yield* Semaphore.make(16);
  const withThread = makeThreadLock();
  const run = <R>(id: ThreadId, task: Effect.Effect<void, never, R>) =>
    FiberSet.run(fibers, withThread(id, capacity.withPermit(task)), {
      startImmediately: true,
    }).pipe(Effect.asVoid);
  return { run, drain: FiberSet.awaitEmpty(fibers) };
});

export function makeThreadLock() {
  const locks = new Map<ThreadId, { semaphore: Semaphore.Semaphore; users: number }>();
  const acquire = (id: ThreadId) =>
    Effect.sync(() => {
      const existing = locks.get(id);
      if (existing) {
        existing.users++;
        return existing;
      }
      const entry = { semaphore: Semaphore.makeUnsafe(1), users: 1 };
      locks.set(id, entry);
      return entry;
    });
  return <A, E, R>(id: ThreadId, task: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      acquire(id),
      ({ semaphore }) => semaphore.withPermit(task),
      (entry) =>
        Effect.sync(() => {
          if (--entry.users === 0) locks.delete(id);
        }),
    );
}
