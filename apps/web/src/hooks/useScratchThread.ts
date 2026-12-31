import { scopeProjectRef } from "@notcodex/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId } from "@notcodex/contracts";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useMemo, useRef } from "react";

import { resolveEnvironmentOptionLabel } from "../components/BranchToolbar.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useEnvironments } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { useNewThreadHandler } from "./useHandleNewThread";

export interface ScratchEnvironment {
  readonly environmentId: EnvironmentId;
  /** Set only when several machines can hold the thread, so the user can tell them apart. */
  readonly machineLabel: string | null;
}

/** The machines that can start a thread without a project, with this device first. */
export function useScratchEnvironments(): ReadonlyArray<ScratchEnvironment> {
  const { environments } = useEnvironments();
  return useMemo(() => {
    const supported = environments
      .filter((row) => row.serverConfig?.environment.capabilities.scratchProjects === true)
      .map((row) => {
        const isPrimary = row.entry.target._tag === "PrimaryConnectionTarget";
        return {
          environmentId: row.environmentId,
          isPrimary,
          label: resolveEnvironmentOptionLabel({
            isPrimary,
            environmentId: row.environmentId,
            runtimeLabel: row.label,
          }),
        };
      })
      .toSorted(
        (left, right) =>
          Number(right.isPrimary) - Number(left.isPrimary) || left.label.localeCompare(right.label),
      );
    return supported.map(({ environmentId, label }) => ({
      environmentId,
      machineLabel: supported.length > 1 ? label : null,
    }));
  }, [environments]);
}

/**
 * Opens a new thread outside any project. The server creates the folder on first
 * use. Resolves to whether the thread opened; failures are shown to the user.
 * Leaving the page while the folder is created cancels the request.
 */
export function useStartScratchThread() {
  const ensureScratch = useAtomCommand(projectEnvironment.ensureScratch, { reportFailure: false });
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  const pendingRef = useRef(false);

  return useCallback(
    async (
      environmentId: EnvironmentId,
      options?: Parameters<typeof handleNewThread>[1],
    ): Promise<boolean> => {
      if (pendingRef.current) return false;
      pendingRef.current = true;
      const requestedFrom = router.state.location.pathname;
      try {
        const result = await ensureScratch({ environmentId, input: {} });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Could not open No project",
                description: error instanceof Error ? error.message : "Check the app data folder.",
              }),
            );
          }
          return false;
        }
        // The new-thread handler reads the page that is open now. After a navigation it
        // would move another draft's content and take the user away from that page.
        if (router.state.location.pathname !== requestedFrom) return false;
        const opened = await settlePromise(() =>
          handleNewThread(scopeProjectRef(environmentId, result.value.projectId), options),
        );
        if (opened._tag === "Failure") {
          const error = squashAtomCommandFailure(opened);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not start a thread",
              description: error instanceof Error ? error.message : "Try again.",
            }),
          );
          return false;
        }
        return true;
      } finally {
        pendingRef.current = false;
      }
    },
    [ensureScratch, handleNewThread, router],
  );
}
