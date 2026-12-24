import { deadlineStore } from "@notcodex/client-runtime/clock";
import { useMemo, useSyncExternalStore } from "react";

export function useDeadlinePassed(deadlineMs: number | null): boolean {
  const store = useMemo(() => deadlineStore(deadlineMs), [deadlineMs]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
