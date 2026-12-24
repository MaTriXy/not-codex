import { sha256 } from "@noble/hashes/sha2";
import {
  ServerConfig,
  type ServerConfigStreamSnapshotUnchangedEvent,
  type ServerProvider,
  type ServerProviderDelta,
  type ServerConfigWireEvent,
  type ServerProviderCheckStamp,
  type ServerConfigStreamEvent,
} from "@notcodex/contracts";
import * as Encoding from "effect/Encoding";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { stableStringify } from "./relaySigning.ts";

const encodeConfig = Schema.encodeSync(ServerConfig);

// Compare the wire representation, including the environment, redacted settings,
// and full provider catalogs. Check times are refreshed separately on each match.
export function serverConfigSnapshotDigest(config: ServerConfig): string {
  const encoded = encodeConfig(config);
  const providers = encoded.providers.map(
    ({ checkedAt: _checkedAt, versionAdvisory, ...provider }) => ({
      ...provider,
      ...(versionAdvisory ? { versionAdvisory: { ...versionAdvisory, checkedAt: undefined } } : {}),
    }),
  );
  const data = stableStringify({ ...encoded, providers });
  return Encoding.encodeHex(sha256(new TextEncoder().encode(data)));
}

function checkStamp(provider: ServerProvider): ServerProviderCheckStamp {
  return {
    instanceId: provider.instanceId,
    checkedAt: provider.checkedAt,
    ...(provider.versionAdvisory
      ? { versionAdvisoryCheckedAt: provider.versionAdvisory.checkedAt }
      : {}),
  };
}

export function serverConfigSnapshotUnchangedEvent(
  config: ServerConfig,
): ServerConfigStreamSnapshotUnchangedEvent {
  return {
    version: 1,
    type: "snapshotUnchanged",
    ...(config.providers.length ? { providerCheckStamps: config.providers.map(checkStamp) } : {}),
  };
}

function applyStamps(
  previous: ServerConfig["providers"],
  stamps: ReadonlyArray<ServerProviderCheckStamp>,
): ServerProvider[] | undefined {
  const byId = new Map(stamps.map((stamp) => [stamp.instanceId, stamp]));
  if (byId.size !== stamps.length) return;
  const providers = previous.slice();
  for (const [index, provider] of providers.entries()) {
    const stamp = byId.get(provider.instanceId);
    if (!stamp) continue;
    byId.delete(provider.instanceId);
    if ((stamp.versionAdvisoryCheckedAt === undefined) !== (provider.versionAdvisory === undefined))
      return;
    if (
      stamp.checkedAt === provider.checkedAt &&
      stamp.versionAdvisoryCheckedAt === provider.versionAdvisory?.checkedAt
    )
      continue;
    providers[index] = {
      ...provider,
      checkedAt: stamp.checkedAt,
      ...(provider.versionAdvisory && stamp.versionAdvisoryCheckedAt !== undefined
        ? {
            versionAdvisory: {
              ...provider.versionAdvisory,
              checkedAt: stamp.versionAdvisoryCheckedAt,
            },
          }
        : {}),
    };
  }
  return byId.size === 0 ? providers : undefined;
}

export function expandSnapshotUnchangedConfig(
  baseline: ServerConfig,
  event: ServerConfigStreamSnapshotUnchangedEvent,
): ServerConfig | undefined {
  const stamps = event.providerCheckStamps ?? [];
  if (stamps.length !== baseline.providers.length) return;
  const providers = applyStamps(baseline.providers, stamps);
  return providers ? { ...baseline, providers } : undefined;
}

/** Leaves each provider's models, slash commands, and skills out when `previous` has the same. */
export function serverProviderDeltas(
  previous: ReadonlyArray<ServerProvider>,
  next: ReadonlyArray<ServerProvider>,
): ServerProviderDelta[] {
  const held = new Map(previous.map((provider) => [provider.instanceId, provider]));
  return next.map((provider) => {
    const base = held.get(provider.instanceId);
    if (base === undefined) return provider;
    const { models, slashCommands, skills, ...rest } = provider;
    return {
      ...rest,
      ...(Equal.equals(base.models, models) ? {} : { models }),
      ...(Equal.equals(base.slashCommands, slashCommands) ? {} : { slashCommands }),
      ...(Equal.equals(base.skills, skills) ? {} : { skills }),
    };
  });
}

function applyServerProviderDeltas(
  previous: ServerConfig["providers"],
  deltas: ReadonlyArray<ServerProviderDelta>,
): ServerProvider[] | undefined {
  const held = new Map(previous.map((provider) => [provider.instanceId, provider]));
  const providers: ServerProvider[] = [];
  for (const delta of deltas) {
    const base = held.get(delta.instanceId);
    const models = delta.models ?? base?.models;
    const slashCommands = delta.slashCommands ?? base?.slashCommands;
    const skills = delta.skills ?? base?.skills;
    if (!models || !slashCommands || !skills) return;
    providers.push({ ...delta, models, slashCommands, skills });
  }
  return providers;
}

// Each subscription tracks its own last delivered list. Compare after
// debouncing so a skipped update can never become a client's baseline.
export function providerStatusUpdate(
  previous: ServerConfig["providers"],
  providers: ServerConfig["providers"],
  options: { readonly providerStatusDeltas?: boolean; readonly checkStampDeltas?: boolean },
): ServerConfigWireEvent | undefined {
  if (options.checkStampDeltas && previous.length === providers.length) {
    const stamps: ServerProviderCheckStamp[] = [];
    for (const [index, provider] of providers.entries()) {
      const before = previous[index]!;
      if (!Equal.equals(checkStamp(before), checkStamp(provider)))
        stamps.push(checkStamp(provider));
    }
    const refreshed = stamps.length ? applyStamps(previous, stamps) : previous;
    if (Equal.equals(refreshed, providers)) {
      return stamps.length
        ? { version: 1, type: "checkStampsUpdated", payload: { providers: stamps } }
        : undefined;
    }
  }
  return options.providerStatusDeltas
    ? {
        version: 1,
        type: "providerStatusDeltas",
        payload: { providers: serverProviderDeltas(previous, providers) },
      }
    : { version: 1, type: "providerStatuses", payload: { providers } };
}

export function expandServerConfigEvent(
  event: ServerConfigWireEvent,
  current: ServerConfig | undefined,
  baseline: ServerConfig | undefined,
): ServerConfigStreamEvent | undefined {
  switch (event.type) {
    case "snapshotUnchanged": {
      if (current || !baseline) return;
      const config = expandSnapshotUnchangedConfig(baseline, event);
      return config ? { version: 1, type: "snapshot", config } : undefined;
    }
    case "providerStatusDeltas":
    case "checkStampsUpdated": {
      if (!current) return;
      const providers =
        event.type === "providerStatusDeltas"
          ? applyServerProviderDeltas(current.providers, event.payload.providers)
          : applyStamps(current.providers, event.payload.providers);
      return providers
        ? { version: 1, type: "providerStatuses", payload: { providers } }
        : undefined;
    }
    default:
      return event;
  }
}
