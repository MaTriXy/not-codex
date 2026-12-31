import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderUsageLimits,
  type ProviderUsageLimitsSnapshot,
  type ProviderUsageWindow,
  type ServerConfig,
  WS_METHODS,
} from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/unstable/reactivity";

import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createUsageLimitsAtomFamily,
  formatTimeLeft,
  usageLimitsChanges,
  usageLimitsForInstance,
  viewUsageLimits,
} from "./usageLimits.ts";

const NOW = Date.parse("2027-01-01T06:00:00.000Z");
const MINUTE = 60_000;
const at = (offsetMs: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + offsetMs));

const window = (overrides: Partial<ProviderUsageWindow> = {}): ProviderUsageWindow => ({
  id: "session",
  kind: "session",
  label: "5-hour limit",
  usedPercent: 42,
  resetsAt: at(130 * MINUTE),
  windowDurationMins: 300,
  observedAt: at(-MINUTE),
  ...overrides,
});
const weekly = window({
  id: "weekly",
  kind: "weekly",
  label: "Weekly limit",
  usedPercent: 13,
  resetsAt: at(76 * 60 * MINUTE),
  windowDurationMins: 10_080,
});
const limits = (
  windows: ReadonlyArray<ProviderUsageWindow>,
  instanceId = "codex",
): ProviderUsageLimits => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make("codex"),
  windows,
});

describe("viewUsageLimits", () => {
  it("shows nothing without data", () => {
    expect(viewUsageLimits(null, NOW)).toBeNull();
    expect(viewUsageLimits(limits([]), NOW)).toBeNull();
  });

  it("describes each limit in words and leads with the fullest one", () => {
    const view = viewUsageLimits(limits([window(), { ...weekly, usedPercent: 81.6 }]), NOW);
    expect(view?.headline).toMatchObject({ id: "weekly", shortLabel: "Week" });
    expect(view?.tone).toBe("warning");
    expect(view?.description).toBe(
      "Usage limits. 5-hour limit: 42% used, Resets in 2h 10m. " +
        "Weekly limit: 81% used, Near the limit, Resets in 3d 4h.",
    );
    expect(view?.nextResetAtMs).toBe(NOW + 130 * MINUTE);
  });

  it.each([
    [79.9, "normal", null],
    [80, "warning", "Near the limit"],
    [95, "critical", "Near the limit"],
    [99.9, "critical", "Near the limit"],
    [100, "critical", "Limit reached"],
  ] as const)("marks %s%% as %s", (usedPercent, tone, warning) => {
    expect(viewUsageLimits(limits([window({ usedPercent })]), NOW)?.headline).toMatchObject({
      tone,
      warning,
    });
  });

  it("drops an old percentage once its window resets", () => {
    const usage = limits([window({ usedPercent: 99 }), weekly]);
    const view = viewUsageLimits(usage, NOW + 130 * MINUTE);
    expect(view?.limits[0]).toMatchObject({ usedPercent: null, usedText: "Reset", warning: null });
    expect(view?.headline?.id).toBe("weekly");
    expect(view?.tone).toBe("normal");
    expect(view?.description).not.toContain("99%");
    expect(view?.nextResetAtMs).toBe(Date.parse(weekly.resetsAt!));
  });

  it("ends a reading without a reset time after one window length", () => {
    const { resetsAt: _resetsAt, ...noReset } = window();
    const usage = limits([noReset]);
    expect(viewUsageLimits(usage, NOW)?.headline).toMatchObject({
      usedPercent: 42,
      resetText: null,
    });
    const later = viewUsageLimits(usage, NOW + 300 * MINUTE);
    expect(later?.headline).toBeNull();
    expect(later?.limits).toHaveLength(1);
  });

  it("formats the time left", () => {
    expect(formatTimeLeft(20_000)).toBe("1m");
    expect(formatTimeLeft(60 * MINUTE)).toBe("1h");
    expect(formatTimeLeft(48 * 60 * MINUTE)).toBe("2d");
  });
});

describe("usageLimitsForInstance", () => {
  it("never falls back to another account of the same provider", () => {
    const snapshot = { providers: [limits([window()], "codex_work")] };
    expect(usageLimitsForInstance(snapshot, ProviderInstanceId.make("codex"))).toBeNull();
    expect(usageLimitsForInstance(snapshot, ProviderInstanceId.make("codex_work"))).toBe(
      snapshot.providers[0],
    );
  });
});

describe("createUsageLimitsAtomFamily", () => {
  it("updates only the instance whose limits changed", () => {
    const registry = AtomRegistry.make();
    const snapshot = Atom.make<AsyncResult.AsyncResult<ProviderUsageLimitsSnapshot>>(
      AsyncResult.initial(),
    );
    const usageLimitsAtom = createUsageLimitsAtomFamily(() => snapshot);
    const environmentId = EnvironmentId.make("environment-1");
    const atom = usageLimitsAtom(environmentId, ProviderInstanceId.make("codex"));
    const seen: Array<number | undefined> = [];
    const stop = registry.subscribe(atom, (usage) => seen.push(usage?.windows[0]?.usedPercent), {
      immediate: true,
    });
    // Every snapshot has new objects, as it does after decoding.
    const publish = (personal: number, work: number) =>
      registry.set(
        snapshot,
        AsyncResult.success({
          providers: [
            limits([window({ usedPercent: personal })]),
            limits([window({ usedPercent: work })], "codex_work"),
          ],
        }),
      );
    publish(10, 20);
    publish(10, 30);
    publish(10, 40);
    publish(11, 40);
    expect(seen).toEqual([undefined, 10, 11]);
    expect(usageLimitsAtom(environmentId, ProviderInstanceId.make("codex"))).toBe(atom);
    stop();
    registry.dispose();
  });
});

describe("usageLimitsChanges", () => {
  const makeSession = (
    supported: boolean,
    events: Queue.Queue<ProviderUsageLimitsSnapshot>,
    requests: string[],
  ) =>
    ({
      client: {
        // Lazy, like the real client: only a stream that runs sends a request.
        [WS_METHODS.subscribeProviderUsageLimits]: () =>
          Stream.suspend(() => {
            requests.push("subscribe");
            return Stream.fromQueue(events);
          }),
      },
      initialConfig: Effect.succeed({
        environment: { capabilities: supported ? { providerUsageLimits: true } : {} },
      } as ServerConfig),
    }) as unknown as RpcSession;

  it.effect("reads again after a reconnect and never calls an older server", () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const events = yield* Queue.unbounded<ProviderUsageLimitsSnapshot>();
      const session = yield* SubscriptionRef.make(Option.some(makeSession(true, events, requests)));
      const seen = yield* Queue.unbounded<ProviderUsageLimitsSnapshot>();
      yield* usageLimitsChanges.pipe(
        Stream.runForEach((snapshot) => Queue.offer(seen, snapshot)),
        Effect.provideService(EnvironmentSupervisor, {
          target: { environmentId: "environment-1", label: "Test" },
          session,
        } as unknown as EnvironmentSupervisor["Service"]),
        Effect.forkScoped,
      );

      const first = { providers: [limits([window()])] };
      yield* Queue.offer(events, first);
      expect(yield* Queue.take(seen)).toBe(first);

      // Losing the connection sends nothing, so the last limits stay on screen.
      yield* SubscriptionRef.set(session, Option.none());
      const nextEvents = yield* Queue.unbounded<ProviderUsageLimitsSnapshot>();
      yield* SubscriptionRef.set(session, Option.some(makeSession(true, nextEvents, requests)));
      const second = { providers: [limits([weekly])] };
      yield* Queue.offer(nextEvents, second);
      expect(yield* Queue.take(seen)).toBe(second);
      expect(requests).toHaveLength(2);

      yield* SubscriptionRef.set(session, Option.some(makeSession(false, nextEvents, requests)));
      expect(yield* Queue.take(seen)).toEqual({ providers: [] });
      expect(requests).toHaveLength(2);
    }),
  );
});
