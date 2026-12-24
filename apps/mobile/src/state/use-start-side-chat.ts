import { scopedThreadKey } from "@notcodex/client-runtime/environment";
import { startSideChat } from "@notcodex/client-runtime/operations";
import {
  squashAtomCommandFailure,
  waitForThreadState,
} from "@notcodex/client-runtime/state/runtime";
import type {
  ModelSelection,
  OrchestrationThreadShell,
  ScopedThreadRef,
} from "@notcodex/contracts";
import { makeSideChatAttempts } from "@notcodex/shared/sideChat";
import Storage from "expo-sqlite/kv-store";
import { useCallback } from "react";
import { Alert } from "react-native";
import { prepareTurnAttachments } from "../lib/attachmentUpload";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { mobileMessageDispatchSource } from "./thread-outbox";
import { environmentThreadShells, threadEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";
import {
  clearComposerDraftContent,
  composerDraftsAtom,
  flushComposerDrafts,
  replaceComposerDraftAttachments,
  sameDraftAttachmentIds,
} from "./use-composer-drafts";

// Persist only a digest key and a random child ID. Fail before sending if the
// marker cannot survive an app restart.
const attempt = makeSideChatAttempts(
  uuidv4,
  () => ({
    getItem: (key) => Storage.getItemSync(key),
    setItem: (key, value) => Storage.setItemSync(key, value),
    removeItem: (key) => Storage.removeItemSync(key),
  }),
  true,
);

function confirmForget(warning: string) {
  return new Promise<boolean>((resolve) =>
    Alert.alert(
      "Forget pending send?",
      warning,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Forget", style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}

export function useStartSideChat() {
  const create = useAtomCommand(threadEnvironment.createSideChat, { reportFailure: false });
  const deliver = useAtomCommand(threadEnvironment.deliverSideChatTurn, { reportFailure: false });
  const setRuntime = useAtomCommand(threadEnvironment.setRuntimeMode, { reportFailure: false });
  const setInteraction = useAtomCommand(threadEnvironment.setInteractionMode, {
    reportFailure: false,
  });

  return useCallback(
    async (
      parent: ScopedThreadRef,
      source: OrchestrationThreadShell,
      command?: {
        text: string;
        modelSelection: ModelSelection;
        messageDispatch?: boolean | undefined;
        supportsImageUploads?: boolean | undefined;
      },
    ) => {
      const { environmentId } = parent;
      const key = scopedThreadKey(parent);
      const current = () => appAtomRegistry.get(composerDraftsAtom)[key];
      let snapshot = current();
      const unchanged = () => {
        const value = current();
        return (
          value === snapshot ||
          (!!value &&
            !!snapshot &&
            value.text === snapshot.text &&
            value.modelSelection === snapshot.modelSelection &&
            value.runtimeMode === snapshot.runtimeMode &&
            value.interactionMode === snapshot.interactionMode &&
            value.workspaceSelection === snapshot.workspaceSelection &&
            sameDraftAttachmentIds(value.attachments, snapshot.attachments))
        );
      };
      const draft = snapshot;
      const attachments = draft?.attachments ?? [];
      const runtimeMode = draft?.runtimeMode ?? source.runtimeMode;
      const interactionMode = draft?.interactionMode ?? source.interactionMode;
      const question =
        command && (command.text || attachments.length)
          ? {
              originalText: command.text,
              text: command.text,
              titleSeed: command.text.slice(0, 100) || attachments[0]?.name || "Side chat",
              modelSelection: command.modelSelection,
              runtimeMode,
              interactionMode,
              draftAttachmentIds: attachments.map((a) => a.id),
              attachments: [],
              messageDispatchSource: mobileMessageDispatchSource(
                command.messageDispatch,
                attachments.filter((a) => a.type === "image").length,
              ),
            }
          : null;

      if (command) await flushComposerDrafts();
      const childId = await startSideChat(
        {
          attempt,
          create,
          deliver,
          confirmForget,
          getChild: async (target) => {
            const atom = environmentThreadShells.threadShellAtom(target);
            if (!(await waitForThreadState(appAtomRegistry, atom, (shell) => shell !== null, 5000)))
              throw new Error("Waiting for the side chat to sync. Try again when connected.");
            return appAtomRegistry.get(atom);
          },
          prepare: async (child, pending) => {
            const threadId = child.id;
            // Never overwrite a different permission choice on a recovered fork.
            if (
              (child.runtimeMode !== runtimeMode &&
                (pending.reused || child.runtimeMode !== source.runtimeMode)) ||
              (child.interactionMode !== interactionMode &&
                (pending.reused || child.interactionMode !== source.interactionMode))
            ) {
              pending.confirm();
              throw new Error(
                "The side chat settings changed. Review your draft before starting another side chat.",
              );
            }
            if (child.runtimeMode !== runtimeMode) {
              const result = await setRuntime({ environmentId, input: { threadId, runtimeMode } });
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
            }
            if (child.interactionMode !== interactionMode) {
              const result = await setInteraction({
                environmentId,
                input: { threadId, interactionMode },
              });
              if (result._tag === "Failure") throw squashAtomCommandFailure(result);
            }
            const prepared = await prepareTurnAttachments({
              supportsImageUploads: command?.supportsImageUploads === true,
              environmentId,
              attachments,
              persistUploadedReferences: async (uploaded) => {
                if (!unchanged()) return "abandon";
                replaceComposerDraftAttachments(key, uploaded);
                snapshot = current();
                await flushComposerDrafts();
                return "persisted";
              },
            });
            if (prepared.status === "abandoned" || !unchanged()) {
              throw new Error("The draft changed. Review it before sending.");
            }
            return prepared.attachments;
          },
          onAccepted: async () => {
            if (!command || !unchanged()) return;
            // Draft cleanup releases pending ids only after every other owner lets go.
            clearComposerDraftContent(key);
            await flushComposerDrafts();
          },
        },
        parent,
        question,
      );
      return { threadId: childId, title: question?.titleSeed };
    },
    [create, deliver, setInteraction, setRuntime],
  );
}
