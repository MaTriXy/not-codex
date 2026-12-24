import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import {
  estimateSerializedBytes,
  makeLiveStreamBudget,
  bufferLiveEvents,
  type RetainedLiveItem,
} from "./LiveStreamBudget.ts";

describe("LiveStreamBudget", () => {
  it.effect("closes the source without releasing a batch still waiting for an ACK", () =>
    Effect.gen(function* () {
      const budget = yield* makeLiveStreamBudget({ maxItems: 3 });
      const queue = yield* Queue.unbounded<RetainedLiveItem<{ text: string }>>();
      const sourceClosed = yield* Deferred.make<void>();
      const first = yield* budget.retain({ text: "first" });
      const second = yield* budget.retain({ text: "second" });
      const third = yield* budget.retain({ text: "third" });
      yield* Queue.offerAll(queue, [first, second, third]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const pull = yield* Stream.toPull(
            budget.deliver(
              Stream.fromQueue(queue).pipe(
                Stream.rechunk(1),
                Stream.ensuring(Deferred.succeed(sourceClosed, undefined)),
              ),
            ),
          );
          expect(yield* pull).toEqual([{ text: "first" }]);
          expect(yield* Queue.size(queue)).toBe(0);
          expect((yield* budget.usage).retainedItems).toBe(3);
          const overflow = yield* budget.retain({ text: "fourth" }).pipe(Effect.result);
          expect(overflow._tag).toBe("Failure");
          yield* Deferred.await(sourceClosed);
          yield* budget.closed;
          expect((yield* budget.usage).retainedItems).toBe(1);
        }),
      );
      expect(yield* budget.usage).toEqual({ retainedItems: 0, retainedSerializedBytes: 0 });
    }),
  );

  it.effect("reports the overflow when closing the source interrupts a waiting pull", () =>
    Effect.gen(function* () {
      const budget = yield* makeLiveStreamBudget({ maxItems: 1 });
      const first = yield* budget.retain({ text: "first" });
      const pull = yield* Stream.toPull(
        budget.deliver(
          Stream.concat(Stream.succeed(first), Stream.never).pipe(
            Stream.bufferArray({ capacity: 1 }),
          ),
        ),
      );
      yield* pull;
      const waiting = yield* pull.pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
      yield* budget.retain({ text: "second" });
      yield* budget.retain({ text: "third" }).pipe(Effect.flip);
      expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "LiveStreamBufferError" });
    }),
  );
});

type Event = { readonly sequence: number; readonly text: string; readonly threadId?: string };

describe("estimateSerializedBytes", () => {
  it("matches JSON for escaped, ill-formed, toJSON, and deeply nested values", () => {
    let nested: object = { leaf: "\u001b[31m" };
    for (let depth = 0; depth < 40; depth++) nested = { child: nested };
    const values = [
      { output: "line\n".repeat(1_000) + '\u001b[0m"quoted"\\', "key\n": "é漢😀" },
      { at: { toJSON: () => ({ text: "\t".repeat(100) }) }, list: [1, -2.5, null, undefined] },
      nested,
      { text: "a".repeat(10) + "\ud83d", tail: "\ude00" },
    ];
    for (const value of values) {
      expect(estimateSerializedBytes(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
    }
  });
});

describe("bufferLiveEvents", () => {
  it.effect("releases replaced updates and keeps surviving calls in sequence order", () =>
    Effect.gen(function* () {
      const events = yield* bufferLiveEvents(
        Effect.succeed(
          Stream.fromIterable([
            { sequence: 1, key: "first" },
            { sequence: 2, key: "second" },
            { sequence: 3, key: "first" },
            { sequence: 4, key: undefined },
            { sequence: 5, key: "first" },
          ]),
        ),
        { maxItems: 4, latestKey: (row) => row.key },
      );
      const result = yield* Stream.runCollect(events);
      expect(result.map((row) => row.sequence)).toEqual([2, 3, 4, 5]);
    }),
  );

  it.effect("flushes long runs even before the time window expires", () =>
    Effect.gen(function* () {
      const events = yield* bufferLiveEvents(
        Effect.succeed(
          Stream.fromIterable(Array.from({ length: 513 }, (_, i) => ({ sequence: i + 1 }))),
        ),
        { maxItems: 2, latestKey: () => "same" },
      );
      expect(yield* Stream.runCollect(events)).toEqual([{ sequence: 512 }, { sequence: 513 }]);
    }),
  );

  it.effect("charges distinct pending calls against the same byte budget", () =>
    Effect.gen(function* () {
      const first = { sequence: 1, text: "one" };
      const events = yield* bufferLiveEvents(
        Effect.succeed(Stream.make(first, { sequence: 2, text: "two" })),
        { maxSerializedBytes: estimateSerializedBytes(first), latestKey: (row) => row.text },
      );
      expect(yield* Stream.runDrain(events).pipe(Effect.flip)).toMatchObject({
        _tag: "LiveStreamBufferError",
      });
    }),
  );

  it.effect.each(["items", "bytes"] as const)(
    "releases a stalled subscription after exceeding the %s limit",
    (limit) =>
      Effect.gen(function* () {
        const pubsub = yield* PubSub.unbounded<Event>();
        const closed = yield* Deferred.make<void>();
        const attach = PubSub.subscribe(pubsub).pipe(Effect.map(Stream.fromSubscription));
        const events = yield* bufferLiveEvents(
          attach.pipe(
            Effect.tap(() => Effect.addFinalizer(() => Deferred.succeed(closed, undefined))),
          ),
          limit === "items" ? { maxItems: 1 } : { maxSerializedBytes: 60 },
        );
        const first = { sequence: 1, text: "first" };
        yield* PubSub.publish(pubsub, first);
        yield* PubSub.publish(pubsub, { sequence: 2, text: "second".repeat(10) });
        yield* Deferred.await(closed);
        // Events published during a slow snapshot must not accumulate on the closed subscription.
        yield* PubSub.publish(pubsub, first);
        expect(yield* PubSub.size(pubsub)).toBe(0);
        expect(yield* Stream.runDrain(events).pipe(Effect.flip)).toMatchObject({
          _tag: "LiveStreamBufferError",
        });

        const fresh = yield* bufferLiveEvents(attach, { maxItems: 1 });
        yield* PubSub.publish(pubsub, first);
        expect(yield* fresh.pipe(Stream.take(1), Stream.runCollect)).toEqual([first]);
      }),
  );
});
