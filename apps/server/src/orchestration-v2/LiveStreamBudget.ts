import * as Schema from "effect/Schema";
import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export class LiveStreamBufferError extends Schema.TaggedErrorClass<LiveStreamBufferError>()(
  "LiveStreamBufferError",
  { message: Schema.String },
) {}

export const LIVE_STREAM_MAX_ITEMS = 1_000;
const LIVE_STREAM_MAX_SERIALIZED_BYTES = 8 * 1024 * 1024;

export interface RetainedLiveItem<A> {
  readonly value: A;
  readonly serializedBytes: number;
}

// Escapes grow a string past its UTF-8 length: newlines double, control characters and lone surrogates take six bytes.
// oxlint-disable-next-line no-control-regex -- JSON requires escapes for the entire C0 range.
const JSON_STRING_ESCAPE = /["\\\u0000-\u001f]/;

function jsonStringBytes(value: string): number {
  const len = value.length;
  // Short strings (object keys, IDs, statuses) avoid regex + native Buffer.byteLength FFI overhead;
  // longer payloads use V8's SIMD-accelerated regex/Buffer/JSON.stringify paths.
  if (len <= 64) {
    let bytes = 2;
    for (let i = 0; i < len; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0x20 && code <= 0x7f) {
        bytes += code === 0x22 || code === 0x5c ? 2 : 1;
      } else if (code < 0x20) {
        bytes +=
          code === 0x0a || code === 0x0d || code === 0x09 || code === 0x08 || code === 0x0c ? 2 : 6;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        if (code <= 0xdbff && i + 1 < len) {
          const next = value.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            bytes += 4;
            i += 1;
            continue;
          }
        }
        bytes += 6;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }
  return JSON_STRING_ESCAPE.test(value) || !value.isWellFormed()
    ? Buffer.byteLength(JSON.stringify(value))
    : 2 + Buffer.byteLength(value);
}

const MAX_ESTIMATE_DEPTH = 32;

function estimateJsonBytes(value: unknown, depth = 0): number {
  switch (typeof value) {
    case "string":
      return jsonStringBytes(value);
    case "number": {
      if (!Number.isFinite(value)) return 4;
      if (Number.isInteger(value) && value >= 0 && value < 1_000_000_000) {
        if (value < 10) return 1;
        if (value < 100) return 2;
        if (value < 1_000) return 3;
        if (value < 10_000) return 4;
        if (value < 100_000) return 5;
        if (value < 1_000_000) return 6;
        if (value < 10_000_000) return 7;
        if (value < 100_000_000) return 8;
        return 9;
      }
      return String(value).length;
    }
    case "boolean":
      return value ? 4 : 5;
    case "object": {
      if (value === null) return 4;
      if (depth > MAX_ESTIMATE_DEPTH) return Buffer.byteLength(JSON.stringify(value) ?? "");
      if (DateTime.isDateTime(value)) return 26;
      if ("toJSON" in value && typeof value.toJSON === "function") {
        return estimateJsonBytes(value.toJSON(), depth + 1);
      }
      if (Array.isArray(value)) {
        let total = 2;
        for (let index = 0; index < value.length; index++) {
          if (index > 0) total += 1;
          const entry: unknown = value[index];
          total +=
            entry === undefined || typeof entry === "function" || typeof entry === "symbol"
              ? 4
              : estimateJsonBytes(entry, depth + 1);
        }
        return total;
      }
      let total = 2;
      let first = true;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const entry = record[key];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
          continue;
        }
        if (!first) total += 1;
        first = false;
        total += jsonStringBytes(key) + 1 + estimateJsonBytes(entry, depth + 1);
      }
      return total;
    }
    default:
      return 0;
  }
}

// Immutable events are shared across subscribers; cache sizes without retaining events or serialized copies.
const serializedSizes = new WeakMap<object, number>();

export function estimateSerializedBytes(value: object): number {
  const cached = serializedSizes.get(value);
  if (cached !== undefined) {
    return cached;
  }
  const bytes = estimateJsonBytes(value, 0);
  serializedSizes.set(value, bytes);
  return bytes;
}

export const makeLiveStreamBudget = Effect.fn("makeLiveStreamBudget")(function* (
  limits?: LiveStreamLimits,
) {
  const maxItems = limits?.maxItems ?? LIVE_STREAM_MAX_ITEMS;
  const maxSerializedBytes = limits?.maxSerializedBytes ?? LIVE_STREAM_MAX_SERIALIZED_BYTES;
  const failed = yield* Deferred.make<never, LiveStreamBufferError>();
  const cleanupComplete = yield* Deferred.make<void>();
  let failure: LiveStreamBufferError | undefined;
  const retained = new Set<RetainedLiveItem<unknown>>();
  let retainedSerializedBytes = 0;

  const release = (items: Iterable<RetainedLiveItem<unknown>>) => {
    for (const item of items) {
      if (!retained.delete(item)) {
        continue;
      }
      retainedSerializedBytes -= item.serializedBytes;
    }
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => release(retained)).pipe(
      Effect.andThen(Deferred.succeed(cleanupComplete, undefined)),
    ),
  );

  const check = Effect.suspend(() => (failure ? Effect.fail(failure) : Effect.void));

  const overflow = Effect.fn("LiveStreamBudget.overflow")(function* (
    nextItems: number,
    nextSerializedBytes: number,
  ) {
    failure ??= new LiveStreamBufferError({
      message: "The live event buffer is full. Resume from the last received sequence.",
    });
    yield* Deferred.fail(failed, failure);
    yield* Effect.logWarning("orchestration live event buffer is full", {
      retainedItems: retained.size,
      retainedSerializedBytes,
      nextItems,
      nextSerializedBytes,
      maxItems,
      maxSerializedBytes,
    });
    return yield* failure;
  });

  const retain = <A extends object>(value: A) =>
    Effect.suspend(() => {
      if (failure) {
        return Effect.fail(failure);
      }
      const serializedBytes = estimateSerializedBytes(value);
      const nextItems = retained.size + 1;
      const nextSerializedBytes = retainedSerializedBytes + serializedBytes;
      if (nextItems > maxItems || nextSerializedBytes > maxSerializedBytes) {
        return overflow(nextItems, nextSerializedBytes);
      }
      const item = { value, serializedBytes };
      retained.add(item);
      retainedSerializedBytes = nextSerializedBytes;
      return Effect.succeed(item);
    });

  const deliver = <A, E, R>(stream: Stream.Stream<RetainedLiveItem<A>, E, R>) =>
    Stream.fromPull(
      Effect.gen(function* () {
        yield* check;
        const sourceScope = yield* Scope.fork(yield* Effect.scope);
        const source = {
          pull: yield* Stream.toPull(stream).pipe(Scope.provide(sourceScope)),
        };
        let inFlight: ReadonlyArray<RetainedLiveItem<A>> = [];
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            release(inFlight);
            inFlight = [];
            source.pull = Effect.interrupt;
          }),
        );
        yield* Deferred.await(failed).pipe(
          Effect.catchTags({
            LiveStreamBufferError: (error) =>
              Effect.sync(() => {
                // Release retained source chunks without waiting for an RPC ACK.
                source.pull = Effect.interrupt;
              }).pipe(
                Effect.andThen(Scope.close(sourceScope, Exit.fail(error))),
                Effect.andThen(
                  Effect.sync(() => {
                    const delivered = new Set<RetainedLiveItem<unknown>>(inFlight);
                    for (const item of retained) {
                      if (!delivered.has(item)) {
                        release([item]);
                      }
                    }
                  }),
                ),
                Effect.andThen(Deferred.succeed(cleanupComplete, undefined)),
              ),
          }),
          Effect.forkScoped,
        );
        return Effect.gen(function* () {
          // RpcServer requests the next batch after ACK; dequeueing does not end delivery.
          release(inFlight);
          inFlight = [];
          yield* check;
          const items = yield* Effect.raceFirst(source.pull, Deferred.await(failed)).pipe(
            // Closing the source on overflow can interrupt its pull before `failed` settles the race.
            Effect.tapCause(() => check),
          );
          inFlight = items;
          yield* check;
          return Arr.map(items, (item) => item.value);
        });
      }),
    ).pipe(Stream.scoped);

  return {
    retain,
    release,
    deliver,
    check,
    failed: Deferred.await(failed),
    closed: Deferred.await(cleanupComplete),
    usage: Effect.sync(() => ({ retainedItems: retained.size, retainedSerializedBytes })),
  };
});

type LiveStreamBudget = Effect.Success<ReturnType<typeof makeLiveStreamBudget>>;

type LiveStreamLimits = {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
};

const retainLiveStream = Effect.fn("LiveStreamBudget.retainLiveStream")(function* <
  A extends object,
  E,
  R,
>(
  source: Stream.Stream<A, E, R>,
  budget: LiveStreamBudget,
  latestKey?: (item: A) => string | undefined,
) {
  const queue = yield* Queue.unbounded<
    RetainedLiveItem<A>,
    E | LiveStreamBufferError | Cause.Done
  >();
  const scope = yield* Effect.scope;
  const pending = new Map<string, RetainedLiveItem<A>>();
  let pendingCount = 0;
  let timerRunning = false;
  let closed = false;

  // Pending updates share the byte and row limits with queued and in-flight
  // items. Moving a batch into the delivery queue does not release its charge.
  const flush = () => {
    if (pending.size === 0) return;
    pendingCount = 0;
    Queue.offerAllUnsafe(queue, pending.values());
    pending.clear();
  };
  const offer = Effect.fnUntraced(function* (value: A) {
    const key = latestKey?.(value);
    if (key === undefined) {
      flush();
      return yield* Queue.offer(queue, yield* budget.retain(value));
    }

    const previous = pending.get(key);
    if (previous) {
      pending.delete(key);
      budget.release([previous]);
    }
    // Reinsertion orders the survivors by their latest event sequence.
    const item = yield* budget.retain(value);
    pending.set(key, item);
    if (++pendingCount >= 512) {
      flush();
    } else if (!timerRunning) {
      timerRunning = true;
      yield* Effect.sleep("50 millis").pipe(
        Effect.andThen(
          Effect.sync(() => {
            timerRunning = false;
            flush();
          }),
        ),
        Effect.interruptible,
        Effect.forkIn(scope),
      );
    }
    return true;
  });
  const close = Effect.fn("LiveStreamBudget.close")(function* (error?: LiveStreamBufferError) {
    if (closed) return;
    closed = true;
    budget.release(pending.values());
    pending.clear();
    budget.release(yield* Queue.clear(queue).pipe(Effect.orElseSucceed(() => [])));
    if (error) yield* Queue.fail(queue, error);
    yield* Queue.shutdown(queue);
  });
  yield* Effect.addFinalizer(() => close());
  yield* budget.failed.pipe(Effect.catchTags({ LiveStreamBufferError: close }), Effect.forkScoped);
  yield* source.pipe(
    Stream.runForEach((value) => offer(value).pipe(Effect.uninterruptible)),
    Effect.andThen(Effect.sync(flush)),
    Effect.raceFirst(budget.failed),
    Effect.exit,
    Effect.flatMap((exit) =>
      Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause) : Queue.end(queue),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return Stream.fromQueue(queue);
});

// Acquire before the high-water mark or snapshot read. On overflow drop this
// subscription immediately, even if the client is still reading the replay.
export const bufferLiveEvents = Effect.fn("bufferLiveEvents")(function* <A extends object>(
  subscribe: Effect.Effect<Stream.Stream<A>, never, Scope.Scope>,
  limits?: LiveStreamLimits & { readonly latestKey?: (item: A) => string | undefined },
) {
  const budget = yield* makeLiveStreamBudget(limits);
  const scope = yield* Scope.fork(yield* Effect.scope);
  const source = yield* subscribe.pipe(Scope.provide(scope));
  const buffered = yield* retainLiveStream(
    source.pipe(Stream.ensuring(Scope.close(scope, Exit.void))),
    budget,
    limits?.latestKey,
  );
  return budget.deliver(buffered);
});
