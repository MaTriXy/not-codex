/**
 * Keeps the latest usage limits of each provider instance in memory.
 *
 * Provider sessions report limits as a side effect of normal turns. This service only listens to
 * those events: it never asks a provider for its usage. Readings stay out of the event log and out
 * of `ServerProvider`, so an update cannot rewrite caches or re-render threads.
 *
 * @module ProviderUsageLimits
 */
import type {
  ProviderInstanceId,
  ProviderRuntimeEvent,
  ProviderUsageLimitsSnapshot,
  ServerProvider,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ProviderRegistry } from "./Services/ProviderRegistry.ts";
import { ProviderService } from "./Services/ProviderService.ts";
import {
  mergeUsageWindows,
  newReadings,
  readUsageWindows,
  type UsageWindowReading,
} from "./usageWindows.ts";

export class ProviderUsageLimits extends Context.Service<
  ProviderUsageLimits,
  {
    /** The current snapshot, then each change. */
    readonly changes: Stream.Stream<ProviderUsageLimitsSnapshot>;
  }
>()("notcodex/provider/ProviderUsageLimits") {}

const EMPTY: ProviderUsageLimitsSnapshot = { providers: [] };

interface Account {
  readonly status: string;
  readonly type?: string | undefined;
  readonly email?: string | undefined;
}

/** Probes can leave the type or email out. Only two known, different values mean a new account. */
const isOtherAccount = (before: Account, next: Account) =>
  before.status !== next.status ||
  (before.type !== undefined && next.type !== undefined && before.type !== next.type) ||
  (before.email !== undefined && next.email !== undefined && before.email !== next.email);

export const make = Effect.gen(function* () {
  const providerService = yield* ProviderService;
  const providerRegistry = yield* ProviderRegistry;
  const snapshots = yield* SubscriptionRef.make(EMPTY);
  // What each session last reported, by instance and thread.
  const reported = new Map<ProviderInstanceId, Map<string, ReadonlyArray<UsageWindowReading>>>();
  const accounts = new Map<ProviderInstanceId, Account>();

  const record = Effect.fn("ProviderUsageLimits.record")(function* (event: ProviderRuntimeEvent) {
    const instanceId = event.providerInstanceId;
    if (instanceId === undefined) return;
    if (event.type === "session.exited") {
      reported.get(instanceId)?.delete(event.threadId);
      return;
    }
    if (event.type !== "account.rate-limits.updated") return;

    const windows = readUsageWindows(event.provider, event.payload.rateLimits);
    if (windows.length === 0) return;
    const sessions = reported.get(instanceId) ?? new Map();
    reported.set(instanceId, sessions);
    const previous: ReadonlyArray<UsageWindowReading> = sessions.get(event.threadId) ?? [];
    const readings = newReadings(previous, windows);
    if (readings.length === 0) return;
    const updatedIds = new Set(windows.map((window) => window.id));
    sessions.set(event.threadId, [
      ...previous.filter((window) => !updatedIds.has(window.id)),
      ...windows,
    ]);

    yield* SubscriptionRef.updateSome(snapshots, ({ providers }) => {
      const existing = providers.find((provider) => provider.instanceId === instanceId);
      const merged = mergeUsageWindows(existing?.windows ?? [], readings, event.createdAt);
      if (merged === existing?.windows) return Option.none();
      return Option.some({
        providers: [
          ...providers.filter((provider) => provider !== existing),
          { instanceId, driver: event.provider, windows: merged },
        ],
      });
    });
  });

  /** Forgets instances that are gone, and readings of an account that is no longer signed in. */
  const followAccounts = Effect.fn("ProviderUsageLimits.followAccounts")(function* (
    providers: ReadonlyArray<ServerProvider>,
  ) {
    const known = new Set(providers.map((provider) => provider.instanceId));
    const forget = new Set<ProviderInstanceId>();
    for (const instanceId of [...reported.keys(), ...accounts.keys()]) {
      if (!known.has(instanceId)) forget.add(instanceId);
    }
    for (const provider of providers) {
      const { status, type, email } = provider.auth;
      // A pending or failed probe says nothing about the account.
      if (status === "unknown") continue;
      const before = accounts.get(provider.instanceId);
      const isOther = before !== undefined && isOtherAccount(before, { status, type, email });
      if (isOther) forget.add(provider.instanceId);
      accounts.set(provider.instanceId, {
        status,
        type: type ?? (isOther ? undefined : before?.type),
        email: email ?? (isOther ? undefined : before?.email),
      });
    }
    if (forget.size === 0) return;
    for (const instanceId of forget) {
      reported.delete(instanceId);
      if (!known.has(instanceId)) accounts.delete(instanceId);
    }
    yield* SubscriptionRef.updateSome(snapshots, ({ providers: current }) => {
      const kept = current.filter((provider) => !forget.has(provider.instanceId));
      return kept.length === current.length ? Option.none() : Option.some({ providers: kept });
    });
  });

  const providerChanges = yield* providerRegistry.subscribeChanges;
  yield* followAccounts(yield* providerRegistry.getProviders);
  yield* Stream.runForEach(Stream.fromSubscription(providerChanges), followAccounts).pipe(
    Effect.forkScoped,
  );
  yield* Stream.runForEach(providerService.streamEvents, (event) =>
    event.type === "account.rate-limits.updated" || event.type === "session.exited"
      ? record(event).pipe(Effect.ignoreCause({ log: true }))
      : Effect.void,
  ).pipe(Effect.forkScoped);

  return ProviderUsageLimits.of({ changes: SubscriptionRef.changes(snapshots) });
});

export const layer = Layer.effect(ProviderUsageLimits, make);
