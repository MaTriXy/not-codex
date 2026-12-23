import { useCallback, useRef } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef, TurnId } from "@notcodex/contracts";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { useRightPanelStore } from "../rightPanelStore";
import { newThreadId } from "../lib/utils";
import { useAtomCommand } from "../state/use-atom-command";
import { threadEnvironment } from "../state/threads";
import { waitForThreadShell } from "../state/waitForThread";

export function useForkThread() {
  const router = useRouter();
  const navigate = useNavigate();
  const forkThread = useAtomCommand(threadEnvironment.fork, { reportFailure: false });
  const createSideChat = useAtomCommand(threadEnvironment.createSideChat, { reportFailure: false });
  const forkInFlight = useRef(false);
  return useCallback(
    async (
      { environmentId, threadId: sourceThreadId }: ScopedThreadRef,
      sourceTurnId: TurnId | null,
      draft?: string,
    ) => {
      const sourceLocation = router.latestLocation.pathname;
      if (forkInFlight.current) return;
      forkInFlight.current = true;
      try {
        const destination = newThreadId();
        const result =
          sourceTurnId === null
            ? await createSideChat({
                environmentId,
                input: { sourceThreadId, threadId: destination },
              })
            : await forkThread({
                environmentId,
                input: { sourceThreadId, sourceTurnId, threadId: destination },
              });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const reason = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: sourceTurnId === null ? "Could not start side chat" : "Could not fork thread",
              description:
                reason instanceof Error
                  ? reason.message
                  : sourceTurnId === null
                    ? "Check the connection and try again."
                    : "Select a finished response and try again.",
            });
          }
          return;
        }
        if (sourceTurnId === null && draft)
          useComposerDraftStore
            .getState()
            .setPrompt(scopeThreadRef(environmentId, destination), draft);
        if (!(await waitForThreadShell(scopeThreadRef(environmentId, destination)))) {
          toastManager.add({
            type: "info",
            title: sourceTurnId === null ? "Side chat created" : "Thread forked",
            description: "Open the thread from the sidebar when the connection catches up.",
          });
          return;
        }
        if (router.latestLocation.pathname !== sourceLocation) return;
        if (sourceTurnId === null)
          useRightPanelStore
            .getState()
            .openSideChat(scopeThreadRef(environmentId, sourceThreadId), destination);
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: sourceTurnId === null ? sourceThreadId : destination },
        });
      } finally {
        forkInFlight.current = false;
      }
    },
    [router, forkThread, createSideChat, navigate],
  );
}
