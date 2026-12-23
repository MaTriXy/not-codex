import type { EnvironmentId, OrchestrationThreadShell, ScopedThreadRef } from "@notcodex/contracts";
import type { SideChatAttempt, makeSideChatAttempts } from "@notcodex/shared/sideChat";
import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "../state/runtime.ts";
import type { CreateSideChatInput, SideChatTurnInput, StartThreadTurnInput } from "./commands.ts";

export type SideChatQuestion = Pick<
  StartThreadTurnInput,
  "modelSelection" | "runtimeMode" | "interactionMode" | "messageDispatchSource" | "titleSeed"
> & {
  readonly text: string;
  readonly attachments: StartThreadTurnInput["message"]["attachments"];
  readonly draftAttachmentIds: readonly string[];
  readonly originalText: string;
};

const unconfirmed = "Not Codex could not confirm delivery. Your draft is still here.";

type Command<I, A> = (request: {
  environmentId: EnvironmentId;
  input: I;
}) => Promise<AtomCommandResult<A, unknown>>;

export interface StartSideChatOptions {
  readonly attempt: ReturnType<typeof makeSideChatAttempts>;
  readonly legacyKeys?: boolean;
  readonly create: Command<CreateSideChatInput, unknown>;
  readonly deliver: Command<SideChatTurnInput, boolean>;
  readonly getChild: (target: ScopedThreadRef) => Promise<OrchestrationThreadShell | null>;
  readonly confirmForget: (warning: string) => Promise<boolean> | undefined;
  /** Resolve mobile draft settings and uploads only on a new send, never during confirmation. */
  readonly prepare?: (
    child: OrchestrationThreadShell,
    attempt: SideChatAttempt,
  ) => Promise<SideChatQuestion["attachments"]>;
  /** Land the mobile draft update before dropping the pending delivery record. */
  readonly onAccepted?: () => Promise<void>;
}

export async function startSideChat(
  options: StartSideChatOptions,
  parent: ScopedThreadRef,
  question: SideChatQuestion | null,
  draft?: string,
) {
  const { create, deliver } = options;
  const { environmentId } = parent;
  const attempt = options.attempt(
    scopedThreadKey(parent),
    question ? [question.originalText, question.draftAttachmentIds] : (draft ?? null),
    undefined,
    question && options.legacyKeys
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
    const shell = await options.getChild(target);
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
      const forget = await options.confirmForget(
        unconfirmed +
          " Forget the pending send? Sending again could duplicate the question. Cancel to keep checking this delivery on retry.",
      );
      if (forget) attempt.confirm();
      throw new Error(
        forget ? "Pending send forgotten. Review the draft before sending it again." : unconfirmed,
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
        (!options.prepare &&
          (shell.runtimeMode !== question.runtimeMode ||
            shell.interactionMode !== question.interactionMode)) ||
        shell.latestUserMessageAt ||
        shell.latestTurn
      ) {
        attempt.confirm();
        throw new Error(
          "The side chat changed. Check the conversation and permissions before sending.",
        );
      }
      const attachments = options.prepare
        ? await options.prepare(shell, attempt)
        : question.attachments;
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
              attachments,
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
  await options.onAccepted?.();
  attempt.confirm();
  return threadId;
}
