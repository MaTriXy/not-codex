import type { EnvironmentThreadShell } from "@notcodex/client-runtime/state/shell";
import {
  canSettle,
  canSnooze,
  effectiveSettled,
  effectiveSnoozed,
} from "@notcodex/client-runtime/state/thread-settled";

export type ThreadShelf = "pinned" | "snoozed" | "settled";

export function threadShelf(thread: EnvironmentThreadShell, now: string): ThreadShelf | null {
  if (effectiveSnoozed(thread, { now })) return "snoozed";
  if (thread.pinnedAt != null) return "pinned";
  return thread.settledOverride === "settled" &&
    effectiveSettled(thread, { now, serverManaged: true, autoSettleAfterDays: null })
    ? "settled"
    : null;
}

export function nextThreadListTick(threads: readonly EnvironmentThreadShell[], now: number) {
  let next = now - (now % 60000) + 60000;
  for (const thread of threads) {
    if (thread.archivedAt !== null || !thread.snoozedUntil) continue;
    const wake = Date.parse(thread.snoozedUntil);
    if (wake > now && wake < next) next = wake;
  }
  return next;
}

export interface LifecycleCapabilities {
  readonly threadSettlement?: boolean | undefined;
  readonly threadSnooze?: boolean | undefined;
}
export type LifecycleAction = "settle" | "unsettle" | "snooze" | "unsnooze";

export function lifecycleActions(
  thread: EnvironmentThreadShell,
  capabilities: LifecycleCapabilities,
  now: string,
): LifecycleAction[] {
  if (thread.archivedAt !== null) return [];
  if (thread.settledOverride === "settled")
    return capabilities.threadSettlement ? ["unsettle"] : [];
  const actions: LifecycleAction[] = [];
  if (capabilities.threadSettlement && canSettle(thread, { now })) actions.push("settle");
  if (capabilities.threadSnooze) {
    if (effectiveSnoozed(thread, { now })) actions.push("unsnooze");
    else if (canSnooze(thread, { now })) actions.push("snooze");
  }
  return actions;
}
