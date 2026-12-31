import type { ProviderUpdateCandidate } from "@notcodex/client-runtime/provider-update-all";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../hooks/useLocalStorage";

const PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY = "notcodex:provider-update-dismissals:v1";

/** How long "Later" hides an update. */
export const PROVIDER_UPDATE_LATER_MS = 24 * 60 * 60_000;

/**
 * Each update has a `driver:latestVersion` key, so an old choice never covers a newer version.
 * `keys` are skipped for good. `laterUntil` holds the epoch ms when a put-off update returns.
 */
export const ProviderUpdateDismissals = Schema.Struct({
  keys: Schema.Array(Schema.String),
  laterUntil: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
});
export type ProviderUpdateDismissals = typeof ProviderUpdateDismissals.Type;

const NO_DISMISSALS: ProviderUpdateDismissals = { keys: [] };

export const providerUpdateKey = (
  candidate: Pick<ProviderUpdateCandidate, "driver" | "versionAdvisory">,
) => `${candidate.driver}:${candidate.versionAdvisory.latestVersion}`;

export function hiddenProviderUpdateKeys(
  dismissals: ProviderUpdateDismissals,
  now: number,
): ReadonlySet<string> {
  return new Set([
    ...dismissals.keys,
    ...Object.entries(dismissals.laterUntil ?? {}).flatMap(([key, until]) =>
      until > now ? [key] : [],
    ),
  ]);
}

/** When the next put-off update returns, or null when none waits. */
export function nextProviderUpdateReturnAt(
  dismissals: ProviderUpdateDismissals,
  now: number,
): number | null {
  const pending = Object.values(dismissals.laterUntil ?? {}).filter((until) => until > now);
  return pending.length === 0 ? null : Math.min(...pending);
}

/** Drops an earlier choice for this update, and put-off updates that already returned. */
export function restoreProviderUpdate(
  dismissals: ProviderUpdateDismissals,
  key: string,
  now: number,
): ProviderUpdateDismissals {
  return {
    keys: dismissals.keys.filter((skipped) => skipped !== key),
    laterUntil: Object.fromEntries(
      Object.entries(dismissals.laterUntil ?? {}).filter(
        ([putOff, until]) => putOff !== key && until > now,
      ),
    ),
  };
}

export function putOffProviderUpdate(
  dismissals: ProviderUpdateDismissals,
  key: string,
  now: number,
): ProviderUpdateDismissals {
  const rest = restoreProviderUpdate(dismissals, key, now);
  return { ...rest, laterUntil: { ...rest.laterUntil, [key]: now + PROVIDER_UPDATE_LATER_MS } };
}

export function skipProviderUpdate(
  dismissals: ProviderUpdateDismissals,
  key: string,
  now: number,
): ProviderUpdateDismissals {
  const rest = restoreProviderUpdate(dismissals, key, now);
  return { ...rest, keys: [...rest.keys, key] };
}

export function useProviderUpdateDismissals() {
  const [dismissals, setDismissals] = useLocalStorage(
    PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY,
    NO_DISMISSALS,
    ProviderUpdateDismissals,
  );
  // Moves only when a put-off update returns, so waiting costs no renders.
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line notcodex/no-unreasoned-state-sync -- wakes the clock when a put-off update returns, also after the computer slept
  useEffect(() => {
    const returnAt = nextProviderUpdateReturnAt(dismissals, now);
    if (returnAt === null) return;
    const showIfDue = () => {
      if (Date.now() >= returnAt) setNow(Date.now());
    };
    const timer = setTimeout(showIfDue, Math.max(returnAt - Date.now(), 0) + 1);
    document.addEventListener("visibilitychange", showIfDue);
    window.addEventListener("focus", showIfDue);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", showIfDue);
      window.removeEventListener("focus", showIfDue);
    };
  }, [dismissals, now]);

  return {
    hiddenKeys: hiddenProviderUpdateKeys(dismissals, now),
    skippedKeys: dismissals.keys,
    putOff: (key: string) =>
      setDismissals((current) => putOffProviderUpdate(current, key, Date.now())),
    skip: (key: string) => setDismissals((current) => skipProviderUpdate(current, key, Date.now())),
    restore: (key: string) =>
      setDismissals((current) => restoreProviderUpdate(current, key, Date.now())),
  };
}
