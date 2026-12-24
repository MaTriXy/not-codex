import {
  armFreshSession,
  disarmFreshSession,
  freshSessionArms,
} from "@notcodex/client-runtime/state/threads";
import { deadlineStore } from "@notcodex/client-runtime/clock";
import { compactBeforeSendOffer } from "@notcodex/client-runtime/state/contextWindow";
import { canCompactBeforeSend } from "@notcodex/shared/claudeCompaction";
import { isClearComposerCommand } from "@notcodex/shared/composerTrigger";
import { parseSideChatCommand } from "@notcodex/shared/sideChat";
import { useStartSideChat } from "./use-start-side-chat";
import { validateDraftFileAttachments } from "../lib/attachmentUpload";
import { activeSteerTarget } from "@notcodex/shared/waitingRuns";
import { Alert } from "react-native";
import {
  canUpdateLiveClaudeModel,
  needsProviderHandoff,
  pendingHandoffLabel,
  type RestartProviderOption,
  providerHandoffPrompt,
  modelSelectionsEqual,
} from "@notcodex/shared/model";
import { threadEnvironment } from "./threads";
import { useAtomCommand } from "./use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import {
  CommandId,
  MessageId,
  isProviderAvailable,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@notcodex/contracts";
import { safeErrorLogAttributes } from "@notcodex/client-runtime/errors";
import { deriveActiveWorkStartedAt } from "@notcodex/shared/orchestrationTiming";

import { makeQueuedMessageMetadata } from "../lib/commandMetadata";
import {
  convertPastedImagesToAttachments,
  pasteComposerClipboard,
  composerFileUploadLimit,
  pickComposerAttachments,
  type ComposerAttachmentSource,
} from "../lib/composerImages";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import { buildThreadFeed } from "../lib/threadActivity";
import { appAtomRegistry } from "../state/atom-registry";
import {
  appendComposerDraftAttachments,
  appendComposerDraftText,
  clearComposerDraftContent,
  composerDraftsAtom,
  ensureComposerDraftsLoaded,
  getComposerDraftSnapshot,
  sameDraftAttachmentIds,
  removeComposerDraftAttachment,
  setComposerDraftText,
  updateComposerDraftSettings,
  useComposerDraft,
} from "./use-composer-drafts";
import { setPendingConnectionError } from "../state/use-remote-environment-registry";
import { useSelectedThreadDetail } from "../state/use-thread-detail";
import { useThreadSelection } from "../state/use-thread-selection";
import { useEnvironmentServerConfig } from "./entities";
import { enqueueThreadOutboxMessage, mobileMessageDispatchSource } from "./thread-outbox";
import { useThreadOutboxMessages } from "./use-thread-outbox";

export type ThreadSendMode =
  | "compact_before_send"
  | "queue_after_active"
  | "restart_active"
  | RestartProviderOption;

export function appendReviewCommentToDraft(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<DraftComposerAttachment>;
}): void {
  const threadKey = scopedThreadKey(input.environmentId, input.threadId);
  const existing = appAtomRegistry.get(composerDraftsAtom)[threadKey]?.text ?? "";
  const separator = existing.trim().length > 0 && !existing.endsWith("\n") ? "\n\n" : "";
  setComposerDraftText(threadKey, `${existing}${separator}${input.text}`);
  if (input.attachments && input.attachments.length > 0) {
    appendComposerDraftAttachments(threadKey, input.attachments);
  }
}

export function useThreadDraftForThread(input: {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
}) {
  const threadKey =
    input.environmentId && input.threadId
      ? scopedThreadKey(input.environmentId, input.threadId)
      : null;
  const draft = useComposerDraft(threadKey);

  return {
    draftMessage: draft.text,
    draftAttachments: draft.attachments,
  };
}

export function useThreadComposerState(
  onOpenSideChat: (environmentId: EnvironmentId, threadId: ThreadId, title?: string) => void,
) {
  const startSideChat = useStartSideChat();
  const starting = useRef(false);
  const { selectedThread: selectedThreadShell } = useThreadSelection();
  const selectedThreadDetail = useSelectedThreadDetail();
  const config = useEnvironmentServerConfig(selectedThreadShell?.environmentId ?? null);
  const capabilities = config?.environment.capabilities;
  const setThreadModelSelection = useAtomCommand(threadEnvironment.setModelSelection, {
    reportFailure: false,
  });
  const switchProvider = useAtomCommand(threadEnvironment.switchProvider, "switch thread provider");
  const supportsMessageDispatch = capabilities?.messageDispatch;
  const composerDrafts = useAtomValue(composerDraftsAtom);
  const queuedMessagesByThreadKey = useThreadOutboxMessages();

  useEffect(() => {
    ensureComposerDraftsLoaded();
  }, []);

  const selectedThreadKey = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const armed = useAtomValue(freshSessionArms).get(selectedThreadKey ?? "");
  const selectedThreadQueuedMessages = useMemo(
    () => (selectedThreadKey ? (queuedMessagesByThreadKey[selectedThreadKey] ?? []) : []),
    [queuedMessagesByThreadKey, selectedThreadKey],
  );
  const selectedThreadFeed = useMemo(
    () => (selectedThreadDetail ? buildThreadFeed(selectedThreadDetail) : []),
    [selectedThreadDetail],
  );

  const selectedDraft = selectedThreadKey ? composerDrafts[selectedThreadKey] : null;
  const draftMessage = selectedDraft?.text ?? "";
  const draftAttachments = selectedDraft?.attachments ?? [];
  const selectedThreadQueueCount = selectedThreadQueuedMessages.length;
  const selectedThread = selectedThreadDetail ?? selectedThreadShell;
  // A switch committed on another device supersedes an incompatible local pick.
  const resolveDraftModel = useCallback(
    (draft: ModelSelection | null | undefined, saved: ModelSelection) =>
      draft &&
      (!config?.environment.capabilities.providerSwitch ||
        !needsProviderHandoff(config.providers, saved.instanceId, draft.instanceId))
        ? draft
        : saved,
    [config],
  );
  const modelSelection = selectedThread
    ? resolveDraftModel(selectedDraft?.modelSelection, selectedThread.modelSelection)
    : null;
  const runtimeMode = selectedDraft?.runtimeMode ?? selectedThread?.runtimeMode ?? null;
  const interactionMode = selectedDraft?.interactionMode ?? selectedThread?.interactionMode ?? null;

  const selectedThreadSessionActivity = useMemo(() => {
    const selectedThread = selectedThreadDetail ?? selectedThreadShell;
    if (!selectedThread?.session) {
      return null;
    }

    return {
      orchestrationStatus: selectedThread.session.status,
      activeTurnId: selectedThread.session.activeTurnId ?? undefined,
    };
  }, [selectedThreadDetail, selectedThreadShell]);

  const activeWorkStartedAt = useMemo(() => {
    const selectedThread = selectedThreadDetail ?? selectedThreadShell;
    if (!selectedThread) {
      return null;
    }

    return deriveActiveWorkStartedAt(
      selectedThread.latestTurn,
      selectedThreadSessionActivity,
      null,
    );
  }, [selectedThreadDetail, selectedThreadSessionActivity, selectedThreadShell]);

  const canQueueMessage = Boolean(
    selectedThreadShell &&
    supportsMessageDispatch &&
    capabilities?.queueAfterActive &&
    selectedThreadShell.runtimeMode === runtimeMode &&
    selectedThreadShell.interactionMode === interactionMode &&
    (draftAttachments.length > 0 ? capabilities.queuedImages : draftMessage.trim()),
  );
  const compactOffer = useMemo(() => {
    const thread = selectedThreadDetail;
    if (
      !capabilities?.compactBeforeSend ||
      !thread?.latestTurn ||
      thread.latestTurn.state !== "completed" ||
      activeWorkStartedAt ||
      armed ||
      thread.pendingMergeBackFrom ||
      thread.waitingRuns?.length ||
      selectedThreadQueueCount ||
      selectedThreadShell?.hasPendingApprovals ||
      selectedThreadShell?.hasPendingUserInput ||
      !canCompactBeforeSend(thread, thread.modelSelection, thread.latestTurn.turnId, "")
    )
      return null;
    const provider = config?.providers.find(
      (entry) => entry.instanceId === thread.modelSelection.instanceId,
    );
    if (
      !provider?.enabled ||
      !provider.installed ||
      provider.driver !== "claudeAgent" ||
      !isProviderAvailable(provider) ||
      !provider.slashCommands.some((command) => command.name === "compact")
    )
      return null;
    return compactBeforeSendOffer(
      thread.activities,
      thread.messages.findLast((message) => message.role === "user")?.text,
      thread.latestTurn.turnId,
    );
  }, [
    capabilities?.compactBeforeSend,
    selectedThreadDetail,
    activeWorkStartedAt,
    armed,
    selectedThreadQueueCount,
    selectedThreadShell?.hasPendingApprovals,
    selectedThreadShell?.hasPendingUserInput,
    config?.providers,
  ]);
  const deadline = useMemo(
    () => deadlineStore(compactOffer?.deadline ?? null),
    [compactOffer?.deadline],
  );
  const due = useSyncExternalStore(deadline.subscribe, deadline.getSnapshot, deadline.getSnapshot);
  const compactBeforeSend =
    canQueueMessage &&
    due &&
    compactOffer &&
    selectedThreadDetail &&
    canCompactBeforeSend(
      selectedThreadDetail,
      modelSelection ?? undefined,
      compactOffer.turnId,
      draftMessage,
    )
      ? compactOffer
      : null;
  const currentSession = (selectedThreadDetail ?? selectedThreadShell)?.session;
  const restartTurnId =
    canQueueMessage &&
    capabilities?.restartActiveRun &&
    currentSession?.status === "running" &&
    !selectedThreadShell?.hasPendingApprovals &&
    !selectedThreadShell?.hasPendingUserInput
      ? currentSession.activeTurnId
      : null;
  const onNewSideChat = useCallback(
    async (question?: string) => {
      const source = selectedThreadShell;
      if (!source || starting.current) return;
      if (!capabilities?.sideChats || source.sideChatOf || source.archivedAt) {
        Alert.alert(
          "Side chat unavailable",
          capabilities?.sideChats
            ? "Open an active parent thread to start a side chat."
            : "Connect to a server that supports side chats.",
        );
        return;
      }
      starting.current = true;
      try {
        const { environmentId, id: threadId } = source;
        const draft = getComposerDraftSnapshot(scopedThreadKey(environmentId, threadId));
        const result = await startSideChat(
          { environmentId, threadId },
          source,
          question === undefined
            ? undefined
            : {
                text: question,
                modelSelection: resolveDraftModel(draft.modelSelection, source.modelSelection),
                messageDispatch: supportsMessageDispatch,
                supportsImageUploads: capabilities?.attachmentUploads,
              },
        );
        onOpenSideChat(environmentId, result.threadId, result.title);
      } catch (error) {
        Alert.alert(
          "Side chat not started",
          error instanceof Error ? error.message : "Check your connection and try again.",
        );
      } finally {
        starting.current = false;
      }
    },
    [
      capabilities?.sideChats,
      capabilities?.attachmentUploads,
      selectedThreadShell,
      startSideChat,
      onOpenSideChat,
      resolveDraftModel,
      supportsMessageDispatch,
    ],
  );

  const onSendMessage = useCallback(
    async (mode?: ThreadSendMode) => {
      if (!selectedThreadShell) {
        return null;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      const draft = getComposerDraftSnapshot(threadKey);
      const thread = selectedThreadDetail ?? selectedThreadShell;
      const text = draft.text.trim();
      const attachments = draft.attachments;
      const blocked = config && validateDraftFileAttachments({ attachments, serverConfig: config });
      if (blocked) {
        setPendingConnectionError(blocked);
        return null;
      }
      if (text.length === 0 && attachments.length === 0) {
        return null;
      }

      const compact = mode === "compact_before_send";
      if (
        compact &&
        (!compactBeforeSend ||
          !selectedThreadDetail ||
          appAtomRegistry.get(freshSessionArms).has(threadKey) ||
          !canCompactBeforeSend(
            selectedThreadDetail,
            resolveDraftModel(draft.modelSelection, thread.modelSelection),
            compactBeforeSend.turnId,
            text,
          ))
      )
        return null;
      // Older environments can expose a provider command with the same name.
      const question = parseSideChatCommand(
        text,
        capabilities?.sideChats
          ? undefined
          : config?.providers.find(
              (provider) => provider.instanceId === thread.modelSelection.instanceId,
            )?.slashCommands,
      );

      if (question !== null) {
        if (!question && !attachments.length) {
          Alert.alert("Ask a side question", "Type a question after /side or /btw.");
          return null;
        }
        await onNewSideChat(question);
        // The parent feed must not anchor or arm a Live Activity for a child message.
        return null;
      }
      if (capabilities?.freshContext && isClearComposerCommand(text) && !attachments.length) {
        if (selectedThreadDetail?.pendingMergeBackFrom) {
          Alert.alert(
            "Fork context pending",
            "Send a message with the merged context before using /clear.",
          );
          return null;
        }
        armFreshSession(appAtomRegistry, threadKey);
        clearComposerDraftContent(threadKey);
        return null;
      }
      const fresh = appAtomRegistry.get(freshSessionArms).get(threadKey);
      if (fresh && !capabilities?.freshContext) {
        Alert.alert("Fresh sessions unavailable", "Cancel the fresh session to send normally.");
        return null;
      }
      const queueAfterActive =
        compact ||
        mode === "queue_after_active" ||
        (!!fresh &&
          (thread.session?.status === "running" ||
            mode === "restart_active" ||
            typeof mode === "object"));
      const target = !fresh && typeof mode === "object" ? mode : undefined;
      if (
        target &&
        (!capabilities?.restartWithProvider ||
          target.sourceProviderInstanceId !== thread.session?.providerInstanceId)
      )
        return null;
      const outgoingModel =
        target?.selection ?? resolveDraftModel(draft.modelSelection, thread.modelSelection);
      const restart = !fresh && (mode === "restart_active" || !!target);
      if (restart && !restartTurnId) return null;
      const steerTurnId = restart
        ? restartTurnId
        : !fresh &&
            !queueAfterActive &&
            supportsMessageDispatch &&
            !selectedThreadShell.hasPendingApprovals &&
            !selectedThreadShell.hasPendingUserInput
          ? activeSteerTarget(
              thread,
              {
                hasAttachments: attachments.length > 0,
                text,
                modelSelection: outgoingModel,
                runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
                interactionMode: draft.interactionMode ?? thread.interactionMode,
              },
              capabilities,
            )
          : undefined;
      const messageDispatchSource = mobileMessageDispatchSource(
        supportsMessageDispatch,
        attachments.filter((a) => a.type === "image").length,
        !!steerTurnId || (queueAfterActive && capabilities?.queuedImages === true),
      );
      if (
        (queueAfterActive || restart) &&
        (!canQueueMessage ||
          !messageDispatchSource ||
          (draft.runtimeMode ?? thread.runtimeMode) !== selectedThreadShell.runtimeMode ||
          (draft.interactionMode ?? thread.interactionMode) !== selectedThreadShell.interactionMode)
      )
        return null;
      const modelSelectionCommand =
        !queueAfterActive &&
        !steerTurnId &&
        capabilities?.threadModelSelection &&
        outgoingModel.instanceId === thread.modelSelection.instanceId &&
        !modelSelectionsEqual(outgoingModel, thread.modelSelection);
      const metadata = makeQueuedMessageMetadata();
      const messageId = MessageId.make(metadata.messageId);
      try {
        await enqueueThreadOutboxMessage({
          environmentId: selectedThreadShell.environmentId,
          threadId: selectedThreadShell.id,
          messageId,
          commandId: CommandId.make(metadata.commandId),
          ...(messageDispatchSource ? { messageDispatchSource } : {}),
          ...(steerTurnId ? { steerTurnId } : {}),
          ...(restart ? { restartActive: true as const } : {}),
          ...(target ? { sourceProviderInstanceId: target.sourceProviderInstanceId } : {}),
          ...(fresh ? { freshContext: true as const } : {}),
          ...(compact && compactBeforeSend ? { compactBeforeSend: compactBeforeSend.turnId } : {}),
          ...(queueAfterActive ? { queueAfterActive: true as const } : {}),
          text,
          attachments,
          modelSelection: outgoingModel,
          ...(modelSelectionCommand ? { modelSelectionCommand: true as const } : {}),
          runtimeMode: draft.runtimeMode ?? thread.runtimeMode,
          interactionMode: draft.interactionMode ?? thread.interactionMode,
          createdAt: metadata.createdAt,
        });
        if (fresh) disarmFreshSession(appAtomRegistry, threadKey, fresh);
        const current = getComposerDraftSnapshot(threadKey);
        if (
          current.text === draft.text &&
          sameDraftAttachmentIds(current.attachments, draft.attachments)
        )
          clearComposerDraftContent(threadKey);
        return messageId;
      } catch (error) {
        setPendingConnectionError(
          error instanceof Error ? error.message : "Failed to save the queued message.",
        );
        return null;
      }
    },
    [
      selectedThreadDetail,
      selectedThreadShell,
      supportsMessageDispatch,
      config,
      capabilities,
      canQueueMessage,
      compactBeforeSend,
      restartTurnId,
      onNewSideChat,
      resolveDraftModel,
    ],
  );

  const onChangeDraftMessage = useCallback(
    (value: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      setComposerDraftText(threadKey, value);
    },
    [selectedThreadShell],
  );

  const onPickDraftAttachments = useCallback(
    async (source: ComposerAttachmentSource) => {
      if (!selectedThreadShell) return;
      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      const result = await pickComposerAttachments(
        source,
        composerDrafts[threadKey]?.attachments.length ?? 0,
        composerFileUploadLimit(capabilities),
      );
      const overflow = appendComposerDraftAttachments(threadKey, result.attachments);
      if (result.error || overflow)
        setPendingConnectionError(result.error ?? "The attachment limit has been reached.");
    },
    [composerDrafts, selectedThreadShell, capabilities],
  );

  const onPasteIntoDraft = useCallback(async () => {
    if (!selectedThreadShell) {
      return;
    }

    const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
    const result = await pasteComposerClipboard({
      existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
    });
    if (result.images.length > 0) {
      appendComposerDraftAttachments(threadKey, result.images);
    }
    if (result.text) {
      appendComposerDraftText(threadKey, result.text);
    }
    if (result.error) {
      setPendingConnectionError(result.error);
    }
  }, [composerDrafts, selectedThreadShell]);

  const onNativePasteImages = useCallback(
    async (uris: ReadonlyArray<string>) => {
      if (!selectedThreadShell || uris.length === 0) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      try {
        const images = await convertPastedImagesToAttachments({
          uris,
          existingCount: composerDrafts[threadKey]?.attachments.length ?? 0,
        });
        if (images.length > 0) {
          appendComposerDraftAttachments(threadKey, images);
        }
      } catch (error) {
        console.error("[native paste] error converting images", {
          environmentId: selectedThreadShell.environmentId,
          threadId: selectedThreadShell.id,
          uriCount: uris.length,
          ...safeErrorLogAttributes(error),
        });
      }
    },
    [composerDrafts, selectedThreadShell],
  );

  const onRemoveDraftImage = useCallback(
    (imageId: string) => {
      if (!selectedThreadShell) {
        return;
      }

      const threadKey = scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id);
      removeComposerDraftAttachment(threadKey, imageId);
    },
    [selectedThreadShell],
  );

  const onUpdateModelSelection = useCallback(
    (value: ModelSelection) => {
      if (!selectedThreadKey || !selectedThreadShell || !selectedThread) return;
      const save = () => updateComposerDraftSettings(selectedThreadKey, { modelSelection: value });
      const saved = selectedThread.modelSelection.instanceId;
      const source = selectedThread.session?.providerInstanceId ?? saved;
      if (
        value.instanceId === saved ||
        !config?.environment.capabilities.providerSwitch ||
        (!needsProviderHandoff(config.providers, source, saved) &&
          !needsProviderHandoff(config.providers, source, value.instanceId))
      ) {
        save();
        if (capabilities?.threadModelSelection && canUpdateLiveClaudeModel(selectedThread, value)) {
          void setThreadModelSelection({
            environmentId: selectedThreadShell.environmentId,
            input: { threadId: selectedThreadShell.id, modelSelection: value },
          }).then((result) => {
            if (result._tag === "Failure")
              Alert.alert(
                "Could not update the running Claude session.",
                "Your model choice is still saved in the draft.",
              );
          });
        }
        return;
      }
      const entry = config.providers.find((provider) => provider.instanceId === value.instanceId);
      if (!entry || selectedThreadQueueCount > 0) return;
      Alert.alert("Switch provider", providerHandoffPrompt(entry, source === value.instanceId), [
        { text: "Cancel", style: "cancel" },
        {
          text: "Switch",
          onPress: async () => {
            const result = await switchProvider({
              environmentId: selectedThreadShell.environmentId,
              input: {
                threadId: selectedThreadShell.id,
                modelSelection: value,
              },
            });
            if (result._tag === "Success") save();
            else
              Alert.alert(
                "Could not switch providers",
                "Check the connection and finish pending work before switching.",
              );
          },
        },
      ]);
    },
    [
      config,
      selectedThreadKey,
      selectedThreadShell,
      selectedThread,
      capabilities?.threadModelSelection,
      setThreadModelSelection,
      selectedThreadQueueCount,
      switchProvider,
    ],
  );

  const onUpdateRuntimeMode = useCallback(
    (value: RuntimeMode) => {
      if (!selectedThreadKey) {
        return;
      }
      updateComposerDraftSettings(selectedThreadKey, { runtimeMode: value });
    },
    [selectedThreadKey],
  );

  const onUpdateInteractionMode = useCallback(
    (value: ProviderInteractionMode) => {
      if (!selectedThreadKey) {
        return;
      }
      updateComposerDraftSettings(selectedThreadKey, { interactionMode: value });
    },
    [selectedThreadKey],
  );

  return {
    selectedThreadFeed,
    canQueueMessage,
    pendingHandoff:
      !armed && !activeWorkStartedAt && config?.environment.capabilities.providerSwitch
        ? pendingHandoffLabel(selectedThreadDetail, config.providers)
        : null,
    compactBeforeSendTokens: compactBeforeSend?.tokens,
    cancelFreshSession:
      armed && selectedThreadKey
        ? () => disarmFreshSession(appAtomRegistry, selectedThreadKey, armed)
        : undefined,
    canRestartRun: !armed && !!restartTurnId,
    selectedThreadQueueCount,
    activeWorkStartedAt,
    draftMessage,
    draftAttachments,
    modelSelection,
    runtimeMode,
    interactionMode,
    onChangeDraftMessage,
    onPickDraftAttachments,
    onPasteIntoDraft,
    onNativePasteImages,
    onRemoveDraftImage,
    onSendMessage,
    onNewSideChat,
    onUpdateModelSelection,
    onUpdateRuntimeMode,
    onUpdateInteractionMode,
  };
}
