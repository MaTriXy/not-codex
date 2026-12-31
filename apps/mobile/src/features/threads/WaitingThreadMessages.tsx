import {
  threadDeliveryControls,
  waitingRunContent,
  waitingRunEdit,
  type WaitingRunEdit,
} from "@notcodex/client-runtime/state/threads";
import { waitingTurnHint } from "@notcodex/shared/waitingRuns";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@notcodex/contracts";
import {
  type DraftComposerImageAttachment,
  pickComposerImages,
  toUploadChatImageAttachment,
} from "../../lib/composerImages";
import type { ChatAttachment, ModelSelection, EnvironmentId, ThreadId } from "@notcodex/contracts";
import * as Option from "effect/Option";
import { useMemo, useState } from "react";
import { parseSideChatCommand } from "@notcodex/shared/sideChat";
import { Alert, Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/AppText";
import { useThreadDetail } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";

export function WaitingThreadMessages(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  workspaceMissing?: boolean;
  canResumeInterruptedCodex: boolean;
  canResumeInterruptedClaude: boolean;
  canResumeInterruptedOpenCode: boolean;
  canResumeUnsentRun: boolean;
  canRetryPreparation: boolean;
  canHold: boolean;
  canPromote: boolean;
  claudeActiveSteering: boolean;
  canCancel: boolean;
  canMove: boolean;
  canEdit: boolean;
  sideChatsAvailable: boolean;
  canEditAttachments: boolean;
  editModel?: ModelSelection | undefined;
  connected: boolean;
}) {
  const detail = useThreadDetail({ environmentId: props.environmentId, threadId: props.threadId });
  const thread = Option.getOrNull(detail.data);
  const runs = thread?.waitingRuns;
  const messages = thread?.messages;
  const provider = thread?.session?.providerName ?? undefined;
  const content = useMemo(
    () => (runs?.length && messages ? waitingRunContent(runs, messages, provider) : null),
    [runs, messages, provider],
  );
  const control = useAtomCommand(threadEnvironment.controlQueue, "update message queue");
  const {
    waitingControls: controls,
    retryPreparation,
    resumeInterrupted,
    resumeUnsentRun,
  } = threadDeliveryControls(
    thread,
    {
      queueHold: props.canHold,
      promoteQueuedMessage: props.canPromote,
      claudeActiveSteering: props.claudeActiveSteering,
      preparedRunRetry: props.canRetryPreparation,
      resumeInterruptedCodex: props.canResumeInterruptedCodex,
      resumeInterruptedClaude: props.canResumeInterruptedClaude,
      resumeInterruptedOpenCode: props.canResumeInterruptedOpenCode,
      resumeUnsentRun: props.canResumeUnsentRun,
    },
    (input) => void control({ environmentId: props.environmentId, input }),
    props.workspaceMissing,
  );
  const move = useAtomCommand(threadEnvironment.reorderQueuedRun, "reorder queued message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "cancel queued message");
  const edit = useAtomCommand(threadEnvironment.editQueuedRun, "edit queued message");
  const [draft, setDraft] = useState<
    | (Omit<WaitingRunEdit, "attachments"> & {
        attachments?: readonly (ChatAttachment | DraftComposerImageAttachment)[];
        saving?: boolean;
        picking?: boolean;
        error?: string | null;
      })
    | null
  >(null);
  const offline = !props.connected || detail.status !== "live";
  const retryButton =
    retryPreparation || resumeUnsentRun || resumeInterrupted ? (
      <Pressable
        accessibilityRole="button"
        disabled={offline || !!draft}
        onPress={retryPreparation ?? resumeUnsentRun ?? resumeInterrupted?.run}
        className="min-h-11 justify-center px-2 disabled:opacity-50"
      >
        <Text className="text-sm text-foreground">
          {retryPreparation
            ? "Retry worktree setup"
            : resumeUnsentRun
              ? "Resume unsent message"
              : resumeInterrupted?.label}
        </Text>
      </Pressable>
    ) : null;
  if (!runs?.length || !content) return retryButton;
  const target = runs.find((run) => run.runId === draft?.runId);
  const editing = target !== undefined;
  const currentFiles = target ? (content.get(target.messageId)?.attachments ?? []) : [];
  const files = draft?.attachments ?? currentFiles;
  const editInput =
    draft && target
      ? waitingRunEdit(draft, currentFiles, props.canEditAttachments, !!props.editModel)
      : null;
  const renderWaitHint = (messageId: string, index: number) => {
    const hint = waitingTurnHint(content.get(messageId)?.steerBlock, index);
    return hint ? (
      <Text className="max-w-[45%] text-xs text-foreground-muted" numberOfLines={2}>
        {hint}
      </Text>
    ) : null;
  };
  return (
    <ScrollView
      style={{ maxHeight: editing ? 220 : 120 }}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      {retryButton}
      {controls ? (
        <Pressable
          accessibilityRole="button"
          disabled={offline || editing}
          onPress={controls.kind === "hold" ? controls.hold : controls.resume}
          className="min-h-11 justify-center px-2 disabled:opacity-50"
        >
          <Text className="text-sm text-foreground">
            {controls.kind === "hold" ? "Stop and hold queued messages" : "Resume queue"}
          </Text>
        </Pressable>
      ) : null}
      {runs.map(({ runId, messageId, queueHeld }, index) => (
        <View key={runId} className="min-h-10 flex-row items-center gap-2 px-2">
          <Text className="text-xs text-foreground-muted">
            {queueHeld ? "Held" : "Queued"} {index + 1}
          </Text>
          {props.canEdit && draft?.runId === runId ? (
            <>
              <View className="min-w-0 flex-1">
                <AppTextInput
                  accessibilityLabel="Queued message text"
                  className="text-sm text-foreground"
                  multiline
                  editable={!draft.saving && !draft.picking}
                  value={draft.text}
                  onChangeText={(text) => setDraft({ ...draft, text })}
                />
                {props.canEditAttachments ? (
                  <>
                    {files.map((file, i) => (
                      <Pressable
                        key={file.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${file.name}`}
                        disabled={draft.saving || draft.picking}
                        className="min-h-11 justify-center"
                        onPress={() =>
                          setDraft({
                            ...draft,
                            attachments: files.filter((_, index) => i !== index),
                            error: null,
                          })
                        }
                      >
                        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                          × {file.name}
                        </Text>
                      </Pressable>
                    ))}
                    {files.length < PROVIDER_SEND_TURN_MAX_ATTACHMENTS ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Add images"
                        disabled={draft.saving || draft.picking}
                        className="min-h-11 justify-center"
                        onPress={async () => {
                          const picking = { ...draft, picking: true, error: null };
                          setDraft(picking);
                          try {
                            const { images, error } = await pickComposerImages({
                              existingCount: files.length,
                            });

                            setDraft((current) =>
                              current === picking
                                ? {
                                    ...draft,
                                    error,
                                    ...(images.length
                                      ? { attachments: [...files, ...images] }
                                      : {}),
                                  }
                                : current,
                            );
                          } catch {
                            setDraft((current) =>
                              current === picking
                                ? { ...draft, error: "Could not load images." }
                                : current,
                            );
                          }
                        }}
                      >
                        <Text className="text-xs text-foreground">Add images</Text>
                      </Pressable>
                    ) : null}
                    {draft.error ? (
                      <Text className="text-xs text-foreground">{draft.error}</Text>
                    ) : null}
                  </>
                ) : null}
                {props.editModel ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: draft.modelSelection !== undefined }}
                    accessibilityLabel={`Use ${(draft.modelSelection ?? props.editModel).model} for this queued message`}
                    className="min-h-11 justify-center"
                    disabled={draft.saving || draft.picking}
                    onPress={() =>
                      setDraft({
                        ...draft,
                        modelSelection: draft.modelSelection ? undefined : props.editModel,
                      })
                    }
                  >
                    <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                      {draft.modelSelection ? "☑" : "☐"} Use{" "}
                      {(draft.modelSelection ?? props.editModel).model}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Save queued edit"
                className="min-h-11 justify-center px-2 disabled:opacity-50"
                disabled={offline || draft.saving || draft.picking || !editInput}
                onPress={async () => {
                  if (!editInput) return;
                  if (props.sideChatsAvailable && parseSideChatCommand(draft.text) !== null) {
                    Alert.alert("Queued message", "Use the main composer to ask a side question.");
                    return;
                  }
                  setDraft({ ...draft, saving: true });
                  const result = await edit({
                    environmentId: props.environmentId,
                    input: {
                      threadId: props.threadId,
                      ...editInput,
                      ...(draft.attachments
                        ? {
                            attachments: draft.attachments.map((file) =>
                              "dataUrl" in file ? toUploadChatImageAttachment(file) : file,
                            ),
                          }
                        : {}),
                    },
                  });
                  setDraft((current) =>
                    current?.runId === runId ? (result._tag === "Failure" ? draft : null) : current,
                  );
                }}
              >
                <Text className="text-xs text-foreground">Save</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Discard queued edit"
                className="min-h-11 justify-center px-2"
                disabled={draft.saving}
                onPress={() => setDraft(null)}
              >
                <Text className="text-xs text-foreground-muted">Discard</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                {content.get(messageId)?.label ?? "Message"}
              </Text>
              {controls?.kind === "hold" &&
              controls.steer &&
              !queueHeld &&
              content.get(messageId)?.steerable ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Steer with queued message ${index + 1}`}
                  disabled={offline || editing}
                  className="min-h-11 justify-center px-1 disabled:opacity-50"
                  onPress={() => controls.steer?.(runId)}
                >
                  <Text className="text-xs text-foreground">Steer</Text>
                </Pressable>
              ) : null}
              {controls?.kind === "hold" && controls.steer && !queueHeld
                ? renderWaitHint(messageId, index)
                : null}
              {controls?.kind === "resume" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Send queued message ${index + 1} first and resume queue`}
                  disabled={offline || editing}
                  className="min-h-11 justify-center px-1 disabled:opacity-50"
                  onPress={() => controls.start(runId)}
                >
                  <Text className="text-xs text-foreground">Send first</Text>
                </Pressable>
              ) : null}
              {props.canEdit && content.has(messageId) ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Edit queued message ${index + 1}`}
                  disabled={offline || editing}
                  className="min-h-11 justify-center px-2 disabled:opacity-50"
                  onPress={() => setDraft({ runId, text: content.get(messageId)!.text })}
                >
                  <Text className="text-xs text-foreground-muted">Edit</Text>
                </Pressable>
              ) : null}
              {props.canMove && index > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Move queued message ${index + 1} up`}
                  className="min-h-11 justify-center px-2 disabled:opacity-50"
                  disabled={offline}
                  onPress={() =>
                    void move({
                      environmentId: props.environmentId,
                      input: {
                        threadId: props.threadId,
                        runId,
                        beforeRunId: runs[index - 1]!.runId,
                      },
                    })
                  }
                >
                  <Text className="text-xs text-foreground-muted">Move up</Text>
                </Pressable>
              ) : null}
              {props.canCancel ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Cancel queued message ${index + 1}`}
                  className="min-h-11 justify-center px-2 disabled:opacity-50"
                  disabled={offline}
                  onPress={() =>
                    void cancel({
                      environmentId: props.environmentId,
                      input: { threadId: props.threadId, runId },
                    })
                  }
                >
                  <Text className="text-xs text-foreground-muted">Cancel</Text>
                </Pressable>
              ) : null}
            </>
          )}
        </View>
      ))}
    </ScrollView>
  );
}
