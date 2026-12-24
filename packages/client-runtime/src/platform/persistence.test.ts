import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { page } from "../state/threadShellFixture.test-helpers.ts";
import { makeOrderedEnvironmentCache } from "./persistence.ts";

const environmentId = EnvironmentId.make("environment");
const setup = Effect.gen(function* () {
  const encoding = yield* Queue.unbounded<() => boolean>();
  const finish = yield* Queue.unbounded<void>();
  const cache = makeOrderedEnvironmentCache({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedNone,
    saveThread: (_id, _page, write) =>
      Queue.offer(encoding, write.current).pipe(Effect.andThen(Queue.take(finish))),
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeedNone,
    saveVcsRefs: () => Effect.void,
    clear: () => Effect.void,
  });
  const start = Effect.fnUntraced(function* (background = false) {
    const fiber = yield* cache
      .saveThread(environmentId, page, background ? () => true : undefined)
      .pipe(Effect.forkScoped);
    const current = yield* Queue.take(encoding);
    return { fiber, current };
  });
  return { start, cache, finish };
});
describe("thread cache write order", () => {
  it.effect(
    "keeps a foreground write ahead of background work and releases completed entries",
    () =>
      Effect.gen(function* () {
        const h = yield* setup;
        const old = yield* h.start(true);
        const current = yield* h.start();
        expect(old.current()).toBe(false);
        yield* Fiber.interrupt(old.fiber);
        yield* h.cache.saveThread(environmentId, page, () => true);
        expect(current.current()).toBe(true);
        yield* Queue.offer(h.finish, undefined);
        yield* Fiber.join(current.fiber);
        expect(current.current()).toBe(false);
        expect((yield* h.start(true)).current()).toBe(true);
      }),
  );
  it.effect("invalidates pending encoders only for a removed thread or cleared environment", () =>
    Effect.gen(function* () {
      const h = yield* setup;
      const first = yield* h.start();
      yield* h.cache.clear(EnvironmentId.make("other"));
      expect(first.current()).toBe(true);
      yield* h.cache.removeThread(environmentId, page.thread.id);
      expect(first.current()).toBe(false);
      const next = yield* h.start(true);
      yield* h.cache.clear(environmentId);
      expect(next.current()).toBe(false);
    }),
  );
});
