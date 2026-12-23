import { useCallback, useRef } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef, TurnId } from "@notcodex/contracts";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { toastManager } from "../components/ui/toast";
import { newThreadId } from "../lib/utils";
import { useAtomCommand } from "../state/use-atom-command";
import { threadEnvironment } from "../state/threads";
import { waitForThreadShell } from "../state/waitForThread";

export function useForkThread() {
  const router = useRouter();
  const navigate = useNavigate();
  const forkThread = useAtomCommand(threadEnvironment.fork, { reportFailure: false });
  const forkInFlight = useRef(false);
  return useCallback(
    async ({ environmentId, threadId: sourceThreadId }: ScopedThreadRef, sourceTurnId: TurnId) => {
      const sourceLocation = router.latestLocation.pathname;
      if (forkInFlight.current) return;
      forkInFlight.current = true;
      try {
        const destination = newThreadId();
        const result = await forkThread({
          environmentId,
          input: { sourceThreadId, sourceTurnId, threadId: destination },
        });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const reason = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: "Could not fork thread",
              description:
                reason instanceof Error
                  ? reason.message
                  : "Select a finished response and try again.",
            });
          }
          return;
        }
        if (!(await waitForThreadShell(scopeThreadRef(environmentId, destination)))) {
          toastManager.add({
            type: "info",
            title: "Thread forked",
            description: "Open the fork from the sidebar when the connection catches up.",
          });
          return;
        }
        if (router.latestLocation.pathname !== sourceLocation) return;
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: destination },
        });
      } finally {
        forkInFlight.current = false;
      }
    },
    [router, forkThread, navigate],
  );
}
