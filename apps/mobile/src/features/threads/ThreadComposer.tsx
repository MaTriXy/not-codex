import type { ThreadSendMode } from "../../state/use-thread-composer-state";
import { useComposerUploadDisposition } from "../../state/composer-attachment-uploads";
import { providerForSkillMenu } from "@notcodex/client-runtime/providerSkills";
import { parseSideChatCommand } from "@notcodex/shared/sideChat";
import {
  workspaceRecoveryTitle,
  workspaceRecoveryInput,
  workspaceRecoveryState,
} from "@notcodex/client-runtime/state/filesystem";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { useWorkspaceMove } from "./ThreadWorkspaceSheet";
import { SymbolView } from "../../components/AppSymbol";
import { ComposerAttachmentButton } from "../../components/ComposerAttachmentButton";
import { composerFileUploadLimit } from "../../lib/composerImages";
import type { ComposerAttachmentSource } from "../../lib/composerImages";
import {
  restartProviderOptions,
  restartProviderPrompt,
  type RestartProviderOption,
} from "@notcodex/shared/model";
import { ControlPillMenu } from "../../components/ControlPill";
import type {
  EnvironmentId,
  MessageId,
  ModelSelection,
  OrchestrationThreadShell,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig as NotCodexServerConfig,
} from "@notcodex/contracts";
import { StackActions, useFocusEffect, useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  useColorScheme,
  View,
  type ViewStyle,
} from "react-native";
import ImageViewing from "react-native-image-viewing";
import Animated, { FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import { useThemeColor } from "../../lib/useThemeColor";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { scopedThreadKey } from "../../lib/scopedEntities";

import { AppText as Text } from "../../components/AppText";
import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import { GlassSurface } from "../../components/GlassSurface";
import { ComposerEditor, type ComposerEditorHandle } from "../../components/ComposerEditor";
import {
  ComposerInlineControl,
  ComposerToolbarButton,
  ComposerToolbarRow,
  ComposerToolbarScroller,
} from "../../components/ComposerToolbar";
import { WaitingThreadMessages } from "./WaitingThreadMessages";
import { ControlPill } from "../../components/ControlPill";
import { ProviderIcon } from "../../components/ProviderIcon";
import type { DraftComposerAttachment } from "../../lib/composerImages";
import { buildModelOptions, groupByProvider, threadModelGroups } from "../../lib/modelOptions";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { useComposerCommandMenu } from "./use-composer-command-menu";
import { useLegacyPlanModeEnabled } from "./use-legacy-plan-mode-enabled";
import { ComposerCommandPopover } from "./ComposerCommandPopover";
import {
  type ExistingThreadSettingsRouteSession,
  useExistingThreadSettingsRoutePresentation,
} from "./ThreadSettingsSheet";
import {
  useThreadSettingsSheetPresentation,
  type NavigationWithFinishTransitioning,
} from "./use-thread-settings-sheet-presentation";

/**
 * Height of the collapsed composer (pill + vertical padding, excluding safe-area inset).
 * Exported so the parent can compute feed overlap / content insets.
 */
export const COMPOSER_COLLAPSED_CHROME = 60;

/**
 * Height of the expanded composer (card + toolbar + vertical padding, excluding safe-area inset).
 * Used by the parent to compute the larger feed bottom inset when the composer is focused.
 */
export const COMPOSER_EXPANDED_CHROME = 156;

export interface ThreadComposerProps {
  readonly draftMessage: string;
  readonly draftAttachments: ReadonlyArray<DraftComposerAttachment>;
  readonly placeholder: string;
  readonly contentMaxWidth?: number;
  readonly bottomInset?: number;
  readonly connectionState: RemoteClientConnectionState;
  readonly connectionError: string | null;
  readonly environmentLabel: string | null;
  /**
   * Message sync phase for the selected thread (drives the status pill):
   * "loading" = first fetch, nothing to show yet; "syncing" = cached messages
   * are on screen while they reconcile with the server.
   */
  readonly threadSyncPhase?: "loading" | "syncing" | null;
  readonly selectedThread: OrchestrationThreadShell;
  readonly serverConfig: NotCodexServerConfig | null;
  readonly queueCount: number;
  readonly environmentId: EnvironmentId;
  readonly projectCwd: string | null;
  readonly editorRef?: RefObject<ComposerEditorHandle | null>;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onPickDraftAttachments: (source: ComposerAttachmentSource) => Promise<void>;
  readonly onNativePasteImages: (uris: ReadonlyArray<string>) => Promise<void>;
  readonly onRemoveDraftImage: (imageId: string) => void;
  readonly onStopThread: () => void;
  readonly compactBeforeSendTokens?: number | undefined;
  readonly canQueueMessage: boolean;
  readonly canRestartRun: boolean;
  readonly onSendMessage: (mode?: ThreadSendMode) => Promise<MessageId | null>;
  readonly onUpdateModelSelection: (modelSelection: ModelSelection) => void;
  readonly onUpdateRuntimeMode: (runtimeMode: RuntimeMode) => void;
  readonly onUpdateInteractionMode: (interactionMode: ProviderInteractionMode) => void;
  readonly onReconnectEnvironment: () => void;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /** Fires on editor focus/blur; hosts use it to vet stale keyboard state. */
  readonly onEditorFocusChange?: (focused: boolean) => void;
}

/**
 * The pill / card container — renders with Expo's native GlassView on supported
 * iOS 26+ devices and keeps the existing opaque fallback elsewhere.
 * Exported so NewTaskDraftScreen can render the same composer chrome.
 */
// One timing for every piece of the expanded↔compact morph so the surface,
// toolbar, and siblings move together instead of popping between layouts.
// Android gets NO layout transition: the composer rides the keyboard via
// KeyboardStickyView (frame-synced to the IME), and a time-based morph
// running alongside that translate reads as jitter. Snapping the layout and
// letting the keyboard-synced slide be the only motion looks native there.
const COMPOSER_LAYOUT_TRANSITION =
  Platform.OS === "android" ? undefined : LinearTransition.duration(220);

export function ComposerSurface(props: {
  readonly children: ReactNode;
  readonly style: ViewStyle;
  readonly isDarkMode: boolean;
  /** Existing thread composers morph between pill and card layouts. */
  readonly animateLayout?: boolean;
}) {
  // Drop shadow lives on a wrapper: `overflow: "hidden"` on the surface itself
  // (needed to clip content to the pill shape) would clip the shadow on iOS.
  const shadowStyle: ViewStyle = {
    borderRadius: props.style.borderRadius,
    // Pre-Android 9 devices need elevation for an outset shadow.
    ...(Platform.OS === "android" && Platform.Version < 28
      ? { elevation: 10 }
      : {
          boxShadow: [
            {
              offsetX: 0,
              offsetY: 6,
              blurRadius: 28,
              color: props.isDarkMode ? "rgba(0,0,0,0.35)" : "rgba(0,0,0,0.12)",
            },
          ],
        }),
  };

  return (
    <Animated.View
      layout={props.animateLayout === false ? undefined : COMPOSER_LAYOUT_TRANSITION}
      style={shadowStyle}
    >
      <GlassSurface
        chrome="none"
        fallbackStyle={{
          backgroundColor: props.isDarkMode ? "rgba(44,44,46,0.96)" : "rgba(255,255,255,0.96)",
          borderWidth: 1,
          borderColor: props.isDarkMode ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)",
        }}
        glassEffectStyle="regular"
        // The composer is a passive material containing interactive controls.
        // Expo GlassView defaults to non-interactive and both layouts share it.
        tintColor="transparent"
        style={props.style}
      >
        {props.children}
      </GlassSurface>
    </Animated.View>
  );
}

type ComposerStatusPillState = {
  readonly kind: "unavailable" | "reconnecting" | "syncing";
  readonly label: string;
};

function composerConnectionStatus(input: {
  readonly connectionError: string | null;
  readonly connectionState: RemoteClientConnectionState;
  readonly environmentLabel: string | null;
  readonly threadSyncPhase?: "loading" | "syncing" | null;
}): ComposerStatusPillState | null {
  const environmentLabel = input.environmentLabel ?? "Environment";

  switch (input.connectionState) {
    case "connecting":
    case "reconnecting":
      return {
        kind: "reconnecting",
        label:
          input.connectionError === null
            ? `Reconnecting to ${environmentLabel}...`
            : `Failed to connect. Retrying ${environmentLabel}...`,
      };
    case "offline":
      return { kind: "unavailable", label: "You are offline" };
    case "error":
      return {
        kind: "unavailable",
        label: input.connectionError
          ? `Failed to connect to ${environmentLabel}: ${input.connectionError}`
          : `Failed to connect to ${environmentLabel}`,
      };
    case "available":
      return { kind: "unavailable", label: `${environmentLabel} is not connected` };
    case "connected":
      break;
  }

  // Connected: the pill is the single loading/sync indicator. One stable
  // label per open — "Loading" when starting from scratch, "Syncing" when
  // cached messages are already visible.
  switch (input.threadSyncPhase) {
    case "loading":
      return { kind: "syncing", label: "Loading messages..." };
    case "syncing":
      return { kind: "syncing", label: "Syncing messages..." };
    default:
      return null;
  }
}

const ComposerConnectionStatusPill = memo(function ComposerConnectionStatusPill(props: {
  readonly onPress: () => void;
  readonly status: ComposerStatusPillState;
}) {
  const isReconnecting = props.status.kind !== "unavailable";

  return (
    <View className="items-center pb-2">
      <Pressable
        accessibilityRole="button"
        onPress={props.onPress}
        className="max-w-full flex-row items-center gap-2 rounded-full bg-white/90 px-3 py-2 shadow-sm active:opacity-70 dark:bg-neutral-900/90"
      >
        {isReconnecting ? (
          <ActivityIndicator size="small" color="#8e8e93" />
        ) : (
          <View className="h-2 w-2 rounded-full bg-red-500" />
        )}
        <Text
          className="max-w-[260px] text-sm font-notcodex-bold leading-snug text-foreground"
          numberOfLines={1}
        >
          {props.status.label}
        </Text>
      </Pressable>
    </View>
  );
});

export const ThreadComposer = memo(function ThreadComposer(props: ThreadComposerProps) {
  const navigation = useNavigation();
  const isDarkMode = useColorScheme() === "dark";
  const foregroundColor = useThemeColor("--color-foreground");
  const bodyText = useScaledTextRole("body");
  const fallbackInputRef = useRef<ComposerEditorHandle>(null);
  const inputRef = props.editorRef ?? fallbackInputRef;
  const [isFocused, setIsFocused] = useState(false);
  const settingsSheetPresentation = useThreadSettingsSheetPresentation({
    editorRef: inputRef,
    isEditorFocused: isFocused,
  });
  const settingsRoutePresentation = useExistingThreadSettingsRoutePresentation();
  const settingsRoutePresentedRef = useRef(false);
  const wasExpandedBeforePreviewRef = useRef(false);
  const inFlightThreadIdsRef = useRef(new Set<string>());
  const { onExpandedChange } = props;

  const [previewImageUri, setPreviewImageUri] = useState<string | null>(null);
  const hasContent = props.draftMessage.trim().length > 0 || props.draftAttachments.length > 0;
  // Opening and presentation count as active so the composer stays expanded
  // while focus moves between its native editor and the settings picker.
  const isExpanded = isFocused || settingsSheetPresentation.isActive;
  const capabilities = props.serverConfig?.environment.capabilities;
  const recoveryInput = workspaceRecoveryInput(
    props.selectedThread,
    props.projectCwd,
    capabilities?.threadWorkspaceRecovery,
  );
  const recoveryQuery = useEnvironmentQuery(
    recoveryInput
      ? filesystemEnvironment.workspaceRecovery({
          environmentId: props.environmentId,
          input: recoveryInput,
        })
      : null,
  );
  const folderStatus = workspaceRecoveryState(recoveryInput, recoveryQuery);
  const workspaceMissing = folderStatus !== null && folderStatus !== "directory";
  const scopedThread = { ...props.selectedThread, environmentId: props.environmentId };
  const openMove = useWorkspaceMove(scopedThread);
  const sideChatsAvailable =
    !!capabilities?.sideChats &&
    !props.selectedThread.sideChatOf &&
    !props.selectedThread.archivedAt;
  const sendingSideChat = sideChatsAvailable && parseSideChatCommand(props.draftMessage) !== null;
  const uploadDisposition = useComposerUploadDisposition(
    props.environmentId,
    props.draftAttachments,
    props.serverConfig,
    props.connectionState === "connected",
  );
  const canSend =
    uploadDisposition !== "failed" &&
    hasContent &&
    !workspaceMissing &&
    (!sendingSideChat || props.connectionState === "connected");

  // Notify the parent from the derived value, not focus events: the parent
  // sizes the feed inset from this, and blur-during-sheet would otherwise
  // report collapsed while the composer still renders expanded.
  useEffect(() => {
    onExpandedChange?.(isExpanded);
  }, [isExpanded, onExpandedChange]);

  const onPressImage = useCallback(
    (uri: string) => {
      wasExpandedBeforePreviewRef.current = isFocused;
      setPreviewImageUri(uri);
    },
    [isFocused],
  );

  const closePreview = useCallback(() => {
    setPreviewImageUri(null);
    if (wasExpandedBeforePreviewRef.current) {
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [inputRef]);

  const onEditorFocusChange = props.onEditorFocusChange;
  const handleFocus = useCallback(() => {
    setIsFocused(true);
    onEditorFocusChange?.(true);
  }, [onEditorFocusChange]);

  const handleBlur = useCallback(() => {
    setIsFocused(false);
    onEditorFocusChange?.(false);
  }, [onEditorFocusChange]);
  const showStopAction =
    props.selectedThread.session?.status === "running" ||
    props.selectedThread.session?.status === "starting";

  const stopInsteadOfSend = showStopAction && !hasContent;
  const attachmentButton = (
    <ComposerAttachmentButton
      supportsFiles={!!composerFileUploadLimit(props.serverConfig?.environment.capabilities)}
      onPick={props.onPickDraftAttachments}
    />
  );
  const sendLabel = sendingSideChat
    ? "Ask in side chat"
    : props.connectionState !== "connected" ||
        props.queueCount > 0 ||
        uploadDisposition === "uploading"
      ? "Queue"
      : "Send";
  const currentModelSelection = props.selectedThread.modelSelection;
  const currentRuntimeMode = props.selectedThread.runtimeMode;
  const connectionStatus = composerConnectionStatus({
    connectionError: props.connectionError,
    connectionState: props.connectionState,
    environmentLabel: props.environmentLabel,
    threadSyncPhase: props.threadSyncPhase,
  });
  const toolbarFadeOpaque = isDarkMode ? "rgba(0,0,0,0.95)" : "rgba(255,255,255,0.95)";
  const toolbarFadeTransparent = isDarkMode ? "rgba(0,0,0,0)" : "rgba(255,255,255,0)";
  const selectedProviderStatus = useMemo(() => {
    if (!props.serverConfig) return null;
    return providerForSkillMenu(
      props.serverConfig.providers.find(
        (p) => p.instanceId === props.selectedThread.modelSelection.instanceId,
      ),
      props.serverConfig.settings,
      props.selectedThread.projectId,
      props.selectedThread.toolOverrides,
    );
  }, [
    props.serverConfig,
    props.selectedThread.modelSelection.instanceId,
    props.selectedThread.projectId,
    props.selectedThread.toolOverrides,
  ]);

  const planModeEnabled = useLegacyPlanModeEnabled();
  const composerMenu = useComposerCommandMenu({
    draftMessage: props.draftMessage,
    environmentId: props.environmentId,
    projectCwd: props.projectCwd,
    selectedProviderStatus,
    hasThread: true,
    freshContextAvailable: !!capabilities?.freshContext,
    sideChatsAvailable,
    onChangeDraftMessage: props.onChangeDraftMessage,
    onUpdateInteractionMode: planModeEnabled ? props.onUpdateInteractionMode : undefined,
  });
  const { onSendMessage } = props;

  const submitMessage = useCallback(
    async (mode?: ThreadSendMode) => {
      const threadKey = scopedThreadKey(props.environmentId, props.selectedThread.id);
      if (workspaceMissing || inFlightThreadIdsRef.current.has(threadKey)) return;
      inFlightThreadIdsRef.current.add(threadKey);
      try {
        if (!(await onSendMessage(mode))) return;
        // Sending a prompt starts agent work: arm the lock-screen card while the
        // app is foregrounded and the activity token can be registered. Armed
        // after the send so its preference read and native Activity start don't
        // contend with the queued-message feedback on the tap frame.
        armAgentAwarenessLiveActivityForLocalWork({
          environmentId: props.environmentId,
          threadTitle: props.selectedThread.title,
          projectTitle: props.environmentLabel ?? "Not Codex",
        });
      } finally {
        inFlightThreadIdsRef.current.delete(threadKey);
      }
    },
    [
      onSendMessage,
      workspaceMissing,
      props.environmentId,
      props.environmentLabel,
      props.selectedThread.id,
      props.selectedThread.title,
    ],
  );
  const handleSend = useCallback(() => submitMessage(), [submitMessage]);
  const source = props.selectedThread.session?.providerInstanceId;
  const destinations =
    props.canRestartRun &&
    source &&
    props.serverConfig?.environment.capabilities.restartWithProvider
      ? restartProviderOptions(props.serverConfig.providers, source)
      : [];
  const confirmRestart = (target?: RestartProviderOption) =>
    Alert.alert(
      "Restart this run?",
      target
        ? restartProviderPrompt(target)
        : "Stop the current turn and start a new attempt with this message.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Restart",
          style: "destructive",
          onPress: () => void submitMessage(target ?? "restart_active"),
        },
      ],
    );
  // ── Model menu ───────────────────────────────────────────
  const modelOptions = useMemo(
    () => buildModelOptions(props.serverConfig, currentModelSelection),
    [props.serverConfig, currentModelSelection],
  );
  const providerGroups = useMemo(() => groupByProvider(modelOptions), [modelOptions]);
  const supportsProviderSwitch =
    props.serverConfig?.environment.capabilities.providerSwitch === true;
  const threadProviderGroups = useMemo(
    () =>
      threadModelGroups(providerGroups, currentModelSelection.instanceId, {
        supported: supportsProviderSwitch,
        connected: props.connectionState === "connected",
        busy: showStopAction,
        queued: props.queueCount,
      }),
    [
      providerGroups,
      currentModelSelection.instanceId,
      supportsProviderSwitch,
      props.connectionState,
      showStopAction,
      props.queueCount,
    ],
  );
  const currentModelOption =
    modelOptions.find(
      (option) =>
        option.selection.instanceId === currentModelSelection.instanceId &&
        option.selection.model === currentModelSelection.model,
    ) ?? null;
  const providerOptionDescriptors = useMemo(
    () =>
      resolveProviderOptionDescriptors({
        capabilities: currentModelOption?.capabilities,
        selections: currentModelSelection.options,
      }),
    [currentModelOption?.capabilities, currentModelSelection.options],
  );
  const settingsOwnerId = scopedThreadKey(props.environmentId, props.selectedThread.id);
  const settingsRouteSession = useMemo<ExistingThreadSettingsRouteSession>(
    () => ({
      ownerId: settingsOwnerId,
      environmentId: props.environmentId,
      providerGroups: threadProviderGroups,
      selectedModel: currentModelSelection,
      onSelectModel: (option) => props.onUpdateModelSelection(option.selection),
      optionDescriptors: providerOptionDescriptors,
      onUpdateOptionSelections: (options) =>
        props.onUpdateModelSelection({ ...currentModelSelection, options }),
      runtimeMode: currentRuntimeMode,
      onUpdateRuntimeMode: props.onUpdateRuntimeMode,
    }),
    [
      currentModelSelection,
      currentRuntimeMode,
      props.environmentId,
      props.onUpdateModelSelection,
      props.onUpdateRuntimeMode,
      providerOptionDescriptors,
      settingsOwnerId,
      threadProviderGroups,
    ],
  );
  const openSettings = useCallback(() => {
    settingsRoutePresentation.present(settingsRouteSession);
    settingsSheetPresentation.open();
  }, [settingsRoutePresentation.present, settingsRouteSession, settingsSheetPresentation.open]);

  useEffect(() => {
    if (settingsSheetPresentation.isActive) {
      settingsRoutePresentation.present(settingsRouteSession);
    }
  }, [settingsRoutePresentation.present, settingsRouteSession, settingsSheetPresentation.isActive]);

  useEffect(() => {
    if (!settingsSheetPresentation.isVisible || settingsRoutePresentedRef.current) {
      return;
    }

    settingsRoutePresentedRef.current = true;
    navigation.dispatch(StackActions.push("ThreadSettingsSheet"));
  }, [navigation, settingsSheetPresentation.isVisible]);

  useFocusEffect(
    useCallback(() => {
      if (!settingsRoutePresentedRef.current) {
        return;
      }

      settingsRoutePresentedRef.current = false;
      settingsSheetPresentation.onDismissed();
      settingsRoutePresentation.clear(settingsOwnerId);
    }, [settingsOwnerId, settingsRoutePresentation.clear, settingsSheetPresentation.onDismissed]),
  );

  useEffect(
    () =>
      // UIKit's completion callback for the sheet dismissal, surfaced by the
      // native-stack patch. This is when the queued keyboard restore runs.
      (navigation as unknown as NavigationWithFinishTransitioning).addListener(
        "finishTransitioning",
        settingsSheetPresentation.onStackTransitionsFinished,
      ),
    [navigation, settingsSheetPresentation.onStackTransitionsFinished],
  );

  return (
    <Animated.View
      className="px-4"
      layout={COMPOSER_LAYOUT_TRANSITION}
      style={{
        paddingTop: isExpanded ? 8 : 6,
        paddingBottom: (props.bottomInset ?? 0) + (isExpanded ? 8 : 6),
      }}
    >
      {/* The backdrop gradient lives on a plain View: Reanimated's Animated.View
          silently drops experimental_backgroundImage on Android, which left this
          strip fully transparent and the feed text legible through the composer. */}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: isDarkMode
              ? "linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.6) 55%, rgba(0,0,0,0.9) 100%)"
              : "linear-gradient(to bottom, rgba(255,255,255,0) 0%, rgba(255,255,255,0.6) 55%, rgba(255,255,255,0.9) 100%)",
          },
        ]}
      />
      <Animated.View
        className="relative w-full self-center"
        layout={COMPOSER_LAYOUT_TRANSITION}
        style={{ maxWidth: props.contentMaxWidth }}
      >
        {composerMenu.trigger && composerMenu.items.length > 0 ? (
          <View className="absolute inset-x-0 bottom-full z-10 mb-2">
            <ComposerCommandPopover
              items={composerMenu.items}
              triggerKind={composerMenu.trigger.kind}
              isLoading={composerMenu.isLoading}
              onSelect={composerMenu.onSelect}
            />
          </View>
        ) : null}

        {connectionStatus ? (
          <ComposerConnectionStatusPill
            status={connectionStatus}
            onPress={props.onReconnectEnvironment}
          />
        ) : null}

        {canSend &&
          props.connectionState === "connected" &&
          props.compactBeforeSendTokens !== undefined && (
            <View className="flex-row flex-wrap items-center gap-2 rounded-2xl bg-card px-3 py-1">
              <Text className="min-w-36 flex-1 text-sm text-foreground">
                Claude has {props.compactBeforeSendTokens.toLocaleString()} tokens of context. Send
                keeps the full history.
              </Text>
              <Pressable
                accessibilityRole="button"
                className="py-3 px-1"
                onPress={() => void submitMessage("compact_before_send")}
              >
                <Text className="font-notcodex-medium text-foreground">Compact and send</Text>
              </Pressable>
            </View>
          )}

        {workspaceMissing && recoveryInput && (
          <View accessibilityRole="alert" className="rounded-2xl bg-card px-3 pt-3">
            <Text className="font-notcodex-medium">{workspaceRecoveryTitle(folderStatus)}</Text>
            <Text
              className="text-xs text-foreground-secondary"
              numberOfLines={2}
              ellipsizeMode="middle"
            >
              {recoveryInput.path}
            </Text>
            <View className="flex-row flex-wrap gap-x-4">
              <Pressable
                accessibilityRole="button"
                disabled={recoveryQuery.isPending}
                className="min-h-11 justify-center"
                onPress={recoveryQuery.refresh}
              >
                <Text>Check again</Text>
              </Pressable>
              {openMove && (
                <Pressable
                  accessibilityRole="button"
                  className="min-h-11 justify-center"
                  onPress={() => openMove(scopedThread)}
                >
                  <Text>Move thread…</Text>
                </Pressable>
              )}
              {openMove &&
                folderStatus === "missing" &&
                capabilities?.projectWorkspaceRepair &&
                scopedThread.worktreePath === null && (
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-11 justify-center"
                    onPress={() => openMove(scopedThread, true)}
                  >
                    <Text>Repair project…</Text>
                  </Pressable>
                )}
            </View>
          </View>
        )}
        <WaitingThreadMessages
          sideChatsAvailable={!!capabilities?.sideChats}
          workspaceMissing={workspaceMissing}
          environmentId={props.environmentId}
          threadId={props.selectedThread.id}
          canEdit={props.serverConfig?.environment.capabilities.queuedRunEdit === true}
          canEditAttachments={
            props.serverConfig?.environment.capabilities.queuedRunAttachmentEdit === true
          }
          editModel={
            props.serverConfig?.environment.capabilities.queuedRunModelEdit === true
              ? currentModelSelection
              : undefined
          }
          canResumeInterruptedCodex={
            props.serverConfig?.environment.capabilities.resumeInterruptedCodex === true
          }
          canResumeInterruptedClaude={
            props.serverConfig?.environment.capabilities.resumeInterruptedClaude === true
          }
          canResumeInterruptedOpenCode={
            props.serverConfig?.environment.capabilities.resumeInterruptedOpenCode === true
          }
          canResumeUnsentRun={props.serverConfig?.environment.capabilities.resumeUnsentRun === true}
          canRetryPreparation={
            props.serverConfig?.environment.capabilities.preparedRunRetry === true
          }
          claudeActiveSteering={
            props.serverConfig?.environment.capabilities.claudeActiveSteering === true
          }
          canPromote={props.serverConfig?.environment.capabilities.promoteQueuedMessage === true}
          canHold={props.serverConfig?.environment.capabilities.queueHold === true}
          canMove={props.serverConfig?.environment.capabilities.queuedRunReorder === true}
          canCancel={props.serverConfig?.environment.capabilities.queuedRunCancel === true}
          connected={props.connectionState === "connected"}
        />
        <ComposerSurface
          isDarkMode={isDarkMode}
          style={
            isExpanded
              ? {
                  borderRadius: 26,
                  minHeight: 140,
                  overflow: "hidden" as const,
                  paddingBottom: 6,
                  paddingHorizontal: 14,
                  paddingTop: 14,
                }
              : {
                  borderRadius: 999,
                  overflow: "hidden" as const,
                  flexDirection: "row" as const,
                  alignItems: "center" as const,
                  paddingLeft: 4,
                  paddingRight: 5,
                  paddingVertical: 5,
                }
          }
        >
          {!isExpanded ? attachmentButton : null}
          {/* Attachment strip — inside the card, above the text input */}
          {isExpanded ? (
            <Animated.View
              className={props.draftAttachments.length > 0 ? "pb-2.5" : undefined}
              entering={FadeIn.duration(160)}
              exiting={FadeOut.duration(120)}
            >
              <ComposerAttachmentStrip
                environmentId={props.environmentId}
                attachments={props.draftAttachments}
                onRemove={props.onRemoveDraftImage}
                onPressImage={onPressImage}
              />
            </Animated.View>
          ) : null}

          <View className={isExpanded ? undefined : "min-w-0 flex-1"}>
            <ComposerEditor
              ref={inputRef}
              multiline
              value={props.draftMessage}
              skills={selectedProviderStatus?.skills ?? []}
              selection={composerMenu.selection}
              onChangeText={props.onChangeDraftMessage}
              onSelectionChange={composerMenu.onSelectionChange}
              onPasteImages={(uris) => void props.onNativePasteImages(uris)}
              placeholder={props.placeholder}
              onFocus={handleFocus}
              onBlur={handleBlur}
              onSubmit={canSend ? handleSend : undefined}
              onAlternateSubmit={
                canSend && !sendingSideChat && showStopAction && props.canQueueMessage
                  ? () => void submitMessage("queue_after_active")
                  : undefined
              }
              scrollEnabled={isExpanded}
              // Android: collapsed single line centers natively (gravity) in
              // a pill-height box matching the send button; iOS keeps insets.
              singleLineCentered={!isExpanded}
              contentInsetVertical={isExpanded || Platform.OS === "android" ? 0 : 6}
              style={
                isExpanded
                  ? {
                      minHeight: 72,
                      maxHeight: 160,
                      paddingHorizontal: 4,
                      paddingVertical: 4,
                    }
                  : {
                      height: 36,
                    }
              }
              textStyle={{
                ...bodyText,
                color: foregroundColor,
              }}
            />
          </View>
          {!isExpanded && props.draftAttachments.length > 0 ? (
            <View className="flex-row gap-1 pl-1">
              {props.draftAttachments.slice(0, 3).map((image) => {
                if (image.type === "file")
                  return (
                    <View
                      key={image.id}
                      accessibilityLabel={image.name}
                      className="size-[30px] items-center justify-center rounded-lg bg-subtle"
                    >
                      <SymbolView name="doc.text" size={17} type="monochrome" />
                    </View>
                  );
                const previewUri = image.previewUri ?? image.dataUrl;
                return (
                  <Pressable key={image.id} onPress={() => onPressImage(previewUri)}>
                    <Image
                      source={{ uri: previewUri }}
                      className="size-[30px] rounded-lg bg-subtle"
                      resizeMode="cover"
                    />
                  </Pressable>
                );
              })}
              {props.draftAttachments.length > 3 ? (
                <View className="size-[30px] items-center justify-center rounded-lg bg-subtle-strong">
                  <Text className="text-foreground-muted text-2xs font-notcodex-bold">
                    +{props.draftAttachments.length - 3}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
          {!isExpanded ? (
            <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(100)}>
              {stopInsteadOfSend ? (
                <ControlPill
                  accessibilityLabel="Stop"
                  icon="stop.fill"
                  variant="danger"
                  onPress={props.onStopThread}
                />
              ) : (
                <ControlPill
                  accessibilityLabel={sendLabel}
                  icon="arrow.up"
                  variant="primary"
                  disabled={!canSend}
                  onPress={handleSend}
                />
              )}
            </Animated.View>
          ) : null}
          {isExpanded ? (
            <ComposerToolbarRow paddingBottom={0} paddingHorizontal={0} paddingTop={4}>
              <ComposerToolbarScroller
                fadeOpaque={toolbarFadeOpaque}
                fadeTransparent={toolbarFadeTransparent}
                contentPaddingRight={8}
              >
                {attachmentButton}
                <ComposerInlineControl
                  accessibilityLabel="Model and reasoning settings"
                  emphasized
                  iconNode={
                    <ProviderIcon provider={currentModelOption?.providerDriver} size={16} />
                  }
                  label={currentModelOption?.label ?? currentModelSelection.model}
                  maxWidth={152}
                  onPress={openSettings}
                />
                {!sendingSideChat && showStopAction && props.canQueueMessage ? (
                  <ComposerInlineControl
                    accessibilityLabel="Queue after current run"
                    label="Queue"
                    onPress={() => void submitMessage("queue_after_active")}
                    showChevron={false}
                  />
                ) : null}
                {!sendingSideChat && showStopAction && props.canRestartRun ? (
                  destinations.length ? (
                    <ControlPillMenu
                      actions={[
                        { id: "current", title: "Restart with current provider" },
                        ...destinations.map((target, index) => ({
                          id: String(index),
                          title: "Restart with " + target.label,
                        })),
                      ]}
                      onPressAction={({ nativeEvent }) => {
                        if (nativeEvent.event === "current") confirmRestart();
                        else {
                          const target = destinations[Number(nativeEvent.event)];
                          if (target) confirmRestart(target);
                        }
                      }}
                    >
                      <ComposerInlineControl
                        static
                        accessibilityLabel="Choose a provider to restart"
                        label="Restart"
                      />
                    </ControlPillMenu>
                  ) : (
                    <ComposerInlineControl
                      accessibilityLabel="Stop and restart with this message"
                      label="Restart"
                      onPress={() => confirmRestart()}
                      showChevron={false}
                    />
                  )
                ) : null}
                {showStopAction && hasContent ? (
                  <ComposerToolbarButton
                    accessibilityLabel="Stop"
                    icon="stop.fill"
                    variant="danger"
                    onPress={props.onStopThread}
                    showChevron={false}
                  />
                ) : null}
              </ComposerToolbarScroller>
              <ComposerToolbarButton
                accessibilityLabel={stopInsteadOfSend ? "Stop" : sendLabel}
                icon={stopInsteadOfSend ? "stop.fill" : "arrow.up"}
                variant={stopInsteadOfSend ? "danger" : "primary"}
                disabled={!stopInsteadOfSend && !canSend}
                onPress={stopInsteadOfSend ? props.onStopThread : handleSend}
                showChevron={false}
              />
            </ComposerToolbarRow>
          ) : null}
        </ComposerSurface>

        {/* Queue count */}
        {props.queueCount > 0 ? (
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)}>
            <Text className="pt-2 text-xs text-foreground-muted">
              {props.queueCount} queued message{props.queueCount === 1 ? "" : "s"} will send
              automatically.
            </Text>
          </Animated.View>
        ) : null}
      </Animated.View>

      <ImageViewing
        images={previewImageUri ? [{ uri: previewImageUri }] : []}
        imageIndex={0}
        visible={previewImageUri !== null}
        onRequestClose={closePreview}
        swipeToCloseEnabled
        doubleTapToZoomEnabled
      />
    </Animated.View>
  );
});
