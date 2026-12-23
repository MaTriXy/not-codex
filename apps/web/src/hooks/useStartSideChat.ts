import type { ScopedThreadRef } from "@notcodex/contracts";
import { startSideChat, type SideChatQuestion } from "@notcodex/client-runtime/operations";
import { useCallback } from "react";
import { requestConfirmDialog } from "../confirmDialog";
import { sideChatAttempt } from "../lib/sideChat";
import { readThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForThreadShell } from "../state/waitForThread";

export function useStartSideChat() {
  const create = useAtomCommand(threadEnvironment.createSideChat, { reportFailure: false });
  const deliver = useAtomCommand(threadEnvironment.deliverSideChatTurn, { reportFailure: false });
  return useCallback(
    (parent: ScopedThreadRef, question: SideChatQuestion | null, draft?: string) =>
      startSideChat(
        {
          attempt: sideChatAttempt,
          legacyKeys: true,
          create,
          deliver,
          getChild: async (target) => {
            if (!(await waitForThreadShell(target)))
              throw new Error("Waiting for the side chat to sync. Try again when connected.");
            return readThreadShell(target);
          },
          confirmForget: (warning) => requestConfirmDialog(warning, { variant: "destructive" }),
        },
        parent,
        question,
        draft,
      ),
    [create, deliver],
  );
}
