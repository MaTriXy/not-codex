import { describe, expect, it } from "@effect/vitest";
import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ServerProvider,
  ThreadId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ProviderUsageLimits from "./ProviderUsageLimits.ts";
import { ProviderRegistry } from "./Services/ProviderRegistry.ts";
import { ProviderService } from "./Services/ProviderService.ts";

const CODEX = ProviderDriverKind.make("codex");
const PERSONAL = ProviderInstanceId.make("codex");
const WORK = ProviderInstanceId.make("codex_work");

const provider = (
  instanceId: ProviderInstanceId,
  auth: ServerProvider["auth"] = { status: "authenticated", type: "chatgpt" },
): ServerProvider => ({
  instanceId,
  driver: CODEX,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth,
  checkedAt: "2027-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

const base = (instanceId: ProviderInstanceId, thread: string) => ({
  eventId: EventId.make("event"),
  provider: CODEX,
  providerInstanceId: instanceId,
  threadId: ThreadId.make(thread),
  createdAt: "2027-01-01T06:00:00.000Z",
});

const limits = (
  instanceId: ProviderInstanceId,
  thread: string,
  used: { readonly session?: number; readonly weekly?: number },
): ProviderRuntimeEvent => ({
  ...base(instanceId, thread),
  type: "account.rate-limits.updated",
  payload: {
    rateLimits: {
      rateLimits: {
        ...(used.session === undefined
          ? {}
          : { primary: { usedPercent: used.session, windowDurationMins: 300 } }),
        ...(used.weekly === undefined
          ? {}
          : { secondary: { usedPercent: used.weekly, windowDurationMins: 10_080 } }),
      },
    },
  },
});

const makeHarness = Effect.gen(function* () {
  const events = yield* Queue.unbounded<ProviderRuntimeEvent>();
  const providers = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
  const service = yield* ProviderUsageLimits.make.pipe(
    Effect.provide(
      Layer.merge(
        Layer.mock(ProviderService)({ streamEvents: Stream.fromQueue(events) }),
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([provider(PERSONAL), provider(WORK)]),
          subscribeChanges: PubSub.subscribe(providers),
        }),
      ),
    ),
  );
  const seen = yield* Queue.unbounded<Record<string, ReadonlyArray<number>>>();
  yield* service.changes.pipe(
    Stream.runForEach((snapshot) =>
      Queue.offer(
        seen,
        Object.fromEntries(
          snapshot.providers.map((entry) => [
            entry.instanceId,
            entry.windows.map((window) => window.usedPercent),
          ]),
        ),
      ),
    ),
    Effect.forkScoped,
  );
  expect(yield* Queue.take(seen)).toEqual({});
  return {
    service,
    emit: (event: ProviderRuntimeEvent) => Queue.offer(events, event),
    setProviders: (next: ReadonlyArray<ServerProvider>) => PubSub.publish(providers, next),
    next: Queue.take(seen),
  };
});

describe("ProviderUsageLimits", () => {
  it.effect("keeps each instance apart and merges partial updates", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness;
      yield* h.emit(limits(PERSONAL, "a", { session: 10, weekly: 20 }));
      expect(yield* h.next).toEqual({ codex: [10, 20] });
      yield* h.emit(limits(WORK, "b", { session: 90 }));
      expect(yield* h.next).toEqual({ codex: [10, 20], codex_work: [90] });
      yield* h.emit(limits(PERSONAL, "a", { session: 11 }));
      expect(yield* h.next).toEqual({ codex: [11, 20], codex_work: [90] });
    }),
  );

  it.effect("does not publish repeats or let an idle session bring back an old reading", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness;
      yield* h.emit(limits(PERSONAL, "a", { session: 10 }));
      expect(yield* h.next).toEqual({ codex: [10] });
      yield* h.emit(limits(PERSONAL, "b", { session: 60 }));
      expect(yield* h.next).toEqual({ codex: [60] });
      yield* h.emit(limits(PERSONAL, "a", { session: 10 }));
      yield* h.emit(limits(PERSONAL, "b", { session: 60 }));
      yield* h.emit(limits(PERSONAL, "a", { session: 61 }));
      expect(yield* h.next).toEqual({ codex: [61] });
    }),
  );

  it.effect("gives a new subscriber the current limits", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness;
      yield* h.emit(limits(PERSONAL, "a", { weekly: 33 }));
      yield* h.next;
      const [snapshot] = yield* h.service.changes.pipe(Stream.take(1), Stream.runCollect);
      expect(snapshot?.providers).toMatchObject([
        { instanceId: "codex", driver: "codex", windows: [{ id: "weekly", usedPercent: 33 }] },
      ]);
    }),
  );

  it.effect("forgets limits when the account changes or the instance is removed", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness;
      const signedIn = (email?: string) =>
        provider(PERSONAL, {
          status: "authenticated",
          type: "chatgpt",
          ...(email ? { email } : {}),
        });
      yield* h.emit(limits(PERSONAL, "a", { session: 10 }));
      yield* h.next;
      yield* h.emit(limits(WORK, "b", { session: 90 }));
      yield* h.next;

      // A first email, a missing email and a failed probe do not show a different account.
      yield* h.setProviders([signedIn("one@example.com"), provider(WORK)]);
      yield* h.setProviders([signedIn(), provider(WORK)]);
      yield* h.setProviders([provider(PERSONAL, { status: "unknown" }), provider(WORK)]);
      yield* h.setProviders([signedIn("two@example.com"), provider(WORK)]);
      expect(yield* h.next).toEqual({ codex_work: [90] });

      // The same number from the new account still counts.
      yield* h.emit(limits(PERSONAL, "a", { session: 10 }));
      expect(yield* h.next).toEqual({ codex_work: [90], codex: [10] });

      yield* h.setProviders([signedIn("two@example.com")]);
      expect(yield* h.next).toEqual({ codex: [10] });
    }),
  );
});
