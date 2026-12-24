import type { EnvironmentThreadShell } from "@notcodex/client-runtime/state/shell";
import { resolveSnoozeTimes } from "@notcodex/client-runtime/state/thread-snooze";
import { effectiveSnoozed } from "@notcodex/client-runtime/state/thread-settled";
import { sortPinnedThreadsByOrderKey } from "@notcodex/client-runtime/state/thread-sort";
import * as Cause from "effect/Cause";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState } from "react-native";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useServerConfigs } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { lifecycleActions, nextThreadListTick } from "./threadLifecycle";
import { selectionHaptic } from "./useThreadListActions";

function useThreadListTime(threads: readonly EnvironmentThreadShell[]) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const target = nextThreadListTick(threads, now);
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, target - Date.now()));
    return () => clearTimeout(timer);
  }, [now, threads]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    return () => subscription.remove();
  }, []);
  return now;
}

function useLifecycleCommand() {
  const settle = useAtomCommand(threadEnvironment.settle, { reportFailure: false });
  const unsettle = useAtomCommand(threadEnvironment.unsettle, { reportFailure: false });
  const snooze = useAtomCommand(threadEnvironment.snooze, { reportFailure: false });
  const unsnooze = useAtomCommand(threadEnvironment.unsnooze, { reportFailure: false });
  const pending = useRef(new Set<string>());
  return useCallback(
    async (thread: EnvironmentThreadShell, event: string) => {
      const { environmentId, id: threadId } = thread;
      const key = scopedThreadKey(environmentId, threadId);
      if (pending.current.has(key)) return;
      const current = appAtomRegistry.get(
        environmentThreadShells.threadShellAtom({ environmentId, threadId }),
      );
      const caps = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)
        ?.environment.capabilities;
      if (!current || !caps) return;
      const now = new Date();
      const action = lifecycleActions(current, caps, now.toISOString()).find((id) =>
        id === "snooze" ? event.startsWith("snooze:") : event === id,
      );
      if (!action) return;
      pending.current.add(key);
      try {
        selectionHaptic();
        const execute = () => {
          switch (action) {
            case "settle":
              return settle({ environmentId, input: { threadId } });
            case "unsettle":
              return unsettle({ environmentId, input: { threadId, reason: "user" } });
            case "unsnooze":
              return unsnooze({ environmentId, input: { threadId, reason: "user" } });
            case "snooze": {
              const preset = resolveSnoozeTimes(now).find((item) => event === "snooze:" + item.id);
              if (!preset) return null;
              return snooze({
                environmentId,
                input: { threadId, snoozedUntil: preset.snoozedUntil },
              });
            }
          }
        };
        const result = await execute();
        if (!result || result._tag === "Failure") {
          const error = result
            ? Cause.squash(result.cause)
            : new Error("Select a new snooze time.");
          Alert.alert(
            "Could not update thread",
            error instanceof Error ? error.message : "Try again when connected.",
          );
        }
      } finally {
        pending.current.delete(key);
      }
    },
    [settle, unsettle, snooze, unsnooze],
  );
}

export function useThreadListControls(threads: readonly EnvironmentThreadShell[]) {
  const configs = useServerConfigs();
  const now = useThreadListTime(threads);
  const onAction = useLifecycleCommand();
  return useMemo(() => {
    const nowIso = new Date(now).toISOString();
    const pins = sortPinnedThreadsByOrderKey(
      threads.filter(
        (thread) =>
          thread.pinnedAt != null &&
          thread.archivedAt === null &&
          configs.get(thread.environmentId)?.environment.capabilities.threadPinReorder === true &&
          !effectiveSnoozed(thread, { now: nowIso }),
      ),
    );
    const pinIndices = new Map(
      pins.map((thread, i) => [scopedThreadKey(thread.environmentId, thread.id), i]),
    );
    const presets = resolveSnoozeTimes(new Date(now)).map((preset) => ({
      id: "snooze:" + preset.id,
      title: preset.label,
    }));
    return { now, nowIso, configs, pinIndices, presets, onAction };
  }, [configs, now, onAction, threads]);
}

export type ThreadListControls = ReturnType<typeof useThreadListControls>;
