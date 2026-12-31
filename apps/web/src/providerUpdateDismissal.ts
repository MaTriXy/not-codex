import { useCallback, useEffect, useMemo, useState } from "react";
import * as Schema from "effect/Schema";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  useLocalStorage,
} from "./hooks/useLocalStorage";

export const PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY = "notcodex:provider-update-dismissals:v1";

/** How long "Later" hides an update before the notice shows it again. */
export const PROVIDER_UPDATE_LATER_MS = 24 * 60 * 60_000;

/**
 * Each update has its own key that ends in `driver:latestVersion`, so a newer
 * version is never covered by an older choice. `keys` are skipped for good.
 * `laterUntil` maps an update to the epoch ms when its notice returns; it is
 * absent in documents written before "Later" existed.
 */
export const ProviderUpdateDismissalsSchema = Schema.Struct({
  keys: Schema.Array(Schema.String),
  laterUntil: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
});

export type ProviderUpdateDismissals = typeof ProviderUpdateDismissalsSchema.Type;

const EMPTY_DISMISSALS: ProviderUpdateDismissals = { keys: [] };

/**
 * Older versions stored one key for the whole notice: `codex:1|cursor:2`, or
 * `env-a=codex:1,cursor:2|env-b=codex:1` with several environments. Split those
 * into the per-update keys used now. A per-update key comes back unchanged.
 */
function splitStoredKey(storedKey: string): string[] {
  return storedKey.split("|").flatMap((part) => {
    const separator = part.lastIndexOf("=");
    if (separator === -1) {
      return part.length > 0 ? [part] : [];
    }
    const environmentPrefix = part.slice(0, separator + 1);
    return part
      .slice(separator + 1)
      .split(",")
      .filter((update) => update.length > 0)
      .map((update) => `${environmentPrefix}${update}`);
  });
}

/** Updates the notice must not show at `now`: skipped ones and ones put off until later. */
export function hiddenProviderUpdateKeys(
  dismissals: ProviderUpdateDismissals,
  now: number,
): ReadonlySet<string> {
  const hidden = new Set(dismissals.keys.flatMap(splitStoredKey));
  for (const [key, until] of Object.entries(dismissals.laterUntil ?? {})) {
    if (until > now) {
      hidden.add(key);
    }
  }
  return hidden;
}

/** When the next put-off update returns, or null when none is waiting. */
export function nextProviderUpdateReturnAt(
  dismissals: ProviderUpdateDismissals,
  now: number,
): number | null {
  const pending = Object.values(dismissals.laterUntil ?? {}).filter((until) => until > now);
  return pending.length > 0 ? Math.min(...pending) : null;
}

export function putOffProviderUpdates(
  dismissals: ProviderUpdateDismissals,
  updateKeys: ReadonlyArray<string>,
  until: number,
  now: number,
): ProviderUpdateDismissals {
  const stillPending = Object.entries(dismissals.laterUntil ?? {}).filter(
    ([, until]) => until > now,
  );
  return {
    keys: dismissals.keys,
    laterUntil: Object.fromEntries([
      ...stillPending,
      ...updateKeys.map((key) => [key, until] as const),
    ]),
  };
}

export function skipProviderUpdates(
  dismissals: ProviderUpdateDismissals,
  updateKeys: ReadonlyArray<string>,
): ProviderUpdateDismissals {
  return { ...dismissals, keys: [...new Set([...dismissals.keys, ...updateKeys])] };
}

/** `useLocalStorage` refuses to write over a value it cannot decode, so clear a damaged one. */
function clearUnreadableDismissals(): void {
  try {
    getLocalStorageItem(PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY, ProviderUpdateDismissalsSchema);
  } catch (error) {
    console.error("Could not read provider update dismissals. Starting over.", error);
    try {
      removeLocalStorageItem(PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY);
    } catch {
      // Storage is not available. The notice still stays closed for this session.
    }
  }
}

export function useProviderUpdateDismissals() {
  const [dismissals, setDismissals] = useLocalStorage(
    PROVIDER_UPDATE_DISMISSALS_STORAGE_KEY,
    EMPTY_DISMISSALS,
    ProviderUpdateDismissalsSchema,
  );
  // Moves only when a put-off update returns, so waiting costs no renders.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const returnAt = nextProviderUpdateReturnAt(dismissals, now);
    if (returnAt === null) {
      return;
    }
    const showIfDue = () => {
      const current = Date.now();
      if (current >= returnAt) {
        setNow(current);
      }
    };
    // If this fires early, the new `now` arms the timer again for the rest.
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(returnAt - Date.now(), 0), PROVIDER_UPDATE_LATER_MS),
    );
    // Timers stop while the computer sleeps, so also check when the window is seen again.
    document.addEventListener("visibilitychange", showIfDue);
    window.addEventListener("focus", showIfDue);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", showIfDue);
      window.removeEventListener("focus", showIfDue);
    };
  }, [dismissals, now]);

  const hiddenUpdateKeys = useMemo(
    () => hiddenProviderUpdateKeys(dismissals, now),
    [dismissals, now],
  );

  /** Hides these updates for a limited time and returns when they come back. */
  const putOffUpdates = useCallback(
    (updateKeys: ReadonlyArray<string>): number => {
      const putOffAt = Date.now();
      const until = putOffAt + PROVIDER_UPDATE_LATER_MS;
      clearUnreadableDismissals();
      setDismissals((current) => putOffProviderUpdates(current, updateKeys, until, putOffAt));
      return until;
    },
    [setDismissals],
  );

  const skipUpdates = useCallback(
    (updateKeys: ReadonlyArray<string>) => {
      clearUnreadableDismissals();
      setDismissals((current) => skipProviderUpdates(current, updateKeys));
    },
    [setDismissals],
  );

  return { hiddenUpdateKeys, putOffUpdates, skipUpdates };
}

/**
 * Notices already shown in this session. A shown notice does not open again by
 * itself, except after "Later" runs out. This also holds when storage fails.
 */
export function createShownProviderUpdateNotices() {
  const hiddenUntilByNotice = new Map<string, number>();
  return {
    canShow: (noticeKey: string) => (hiddenUntilByNotice.get(noticeKey) ?? 0) <= Date.now(),
    markShown: (noticeKey: string) => {
      hiddenUntilByNotice.set(noticeKey, Number.POSITIVE_INFINITY);
    },
    hideUntil: (noticeKey: string, until: number) => {
      hiddenUntilByNotice.set(noticeKey, until);
    },
    /** The notice closed without a choice by the user, so it may open again. */
    forget: (noticeKey: string) => {
      hiddenUntilByNotice.delete(noticeKey);
    },
  };
}
