import type { ScopedThreadRef } from "@notcodex/contracts";
import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import type { StartThreadTurnInput } from "@notcodex/client-runtime/operations";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { useCallback } from "react";
import { requestConfirmDialog } from "../confirmDialog";
import { sideChatAttempt } from "../lib/sideChat";
import { readThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForThreadShell } from "../state/waitForThread";

type Question = Pick<
  StartThreadTurnInput,
  "modelSelection" | "runtimeMode" | "interactionMode" | "messageDispatchSource" | "titleSeed"
> & {
  readonly text: string;
  readonly attachments: StartThreadTurnInput["message"]["attachments"];
  readonly draftAttachmentIds: readonly string[];
  readonly originalText: string;
};

const unconfirmed = "Not Codex could not confirm delivery. Your draft is still here.";

export function useStartSideChat() {
  const create = useAtomCommand(threadEnvironment.createSideChat, { reportFailure: false });
  const deliver = useAtomCommand(threadEnvironment.deliverSideChatTurn, { reportFailure: false });
  return useCallback(
    async (parent: ScopedThreadRef, question: Question | null, draft?: string) => {
      const { environmentId } = parent;
      const attempt = sideChatAttempt(
        scopedThreadKey(parent),
        question ? [question.originalText, question.draftAttachmentIds] : (draft ?? null),
        undefined,
        question
          ? {
              text: question.text,
              attachments: question.attachments,
              modelSelection: question.modelSelection,
              runtimeMode: question.runtimeMode,
              interactionMode: question.interactionMode,
            }
          : undefined,
      );
      const { threadId, messageId } = attempt;
      const target = scopeThreadRef(environmentId, threadId);
      const checkChild = async () => {
        if (!(await waitForThreadShell(target)))
          throw new Error("Waiting for the side chat to sync. Try again when connected.");
        const shell = readThreadShell(target);
        if (!shell || shell.archivedAt || shell.sideChatOf?.threadId !== parent.threadId) {
          throw new Error("The side chat is no longer available.");
        }
        return shell;
      };

      if (question && attempt.needsConfirmation) {
        const result = await deliver({
          environmentId,
          input: { type: "confirm", threadId, messageId },
        });
        if (result._tag === "Failure" || !result.value) {
          const forget = await requestConfirmDialog(
            unconfirmed +
              " Forget the pending send? Sending again could duplicate the question. Cancel to keep checking this delivery on retry.",
            { variant: "destructive" },
          );
          if (forget) attempt.confirm();
          throw new Error(
            forget
              ? "Pending send forgotten. Review the draft before sending it again."
              : unconfirmed,
          );
        }
        await checkChild();
      } else {
        const fork = await create({
          environmentId,
          input: {
            sourceThreadId: parent.threadId,
            threadId,
            commandId: attempt.forkId,
          },
        });
        if (fork._tag === "Failure") {
          if (isAtomCommandOutcomeUnknown(fork)) {
            throw new Error("Could not confirm side chat creation. Try again when connected.");
          }
          attempt.confirm();
          throw squashAtomCommandFailure(fork);
        }
        const shell = await checkChild();
        if (question) {
          if (
            shell.runtimeMode !== question.runtimeMode ||
            shell.interactionMode !== question.interactionMode ||
            shell.latestUserMessageAt ||
            shell.latestTurn
          ) {
            attempt.confirm();
            throw new Error(
              "The side chat changed. Check the conversation and permissions before sending.",
            );
          }
          if (!attempt.markSending()) throw new Error(unconfirmed);
          const result = await deliver({
            environmentId,
            input: {
              type: "send",
              threadId,
              turn: {
                commandId: attempt.sendId,
                messageDispatchSource: question.messageDispatchSource,
                message: {
                  messageId,
                  role: "user",
                  text: question.text,
                  attachments: question.attachments,
                },
                titleSeed: question.titleSeed,
                modelSelection: question.modelSelection,
                runtimeMode: question.runtimeMode,
                interactionMode: question.interactionMode,
              },
            },
          });
          if (result._tag === "Failure") {
            if (isAtomCommandOutcomeUnknown(result)) throw new Error(unconfirmed);
            attempt.confirm();
            throw squashAtomCommandFailure(result);
          }
          if (!result.value) throw new Error(unconfirmed + " Retry to check the original message.");
        }
      }
      attempt.confirm();
      return threadId;
    },
    [create, deliver],
  );
}
