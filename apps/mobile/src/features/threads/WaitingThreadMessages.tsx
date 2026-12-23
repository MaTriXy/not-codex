import { waitingRunContent } from "@notcodex/client-runtime/state/threads";
import type { EnvironmentId, RunId, ThreadId } from "@notcodex/contracts";
import * as Option from "effect/Option";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/AppText";
import { useThreadDetail } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";

export function WaitingThreadMessages(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  canCancel: boolean;
  canMove: boolean;
  canEdit: boolean;
  connected: boolean;
}) {
  const detail = useThreadDetail({ environmentId: props.environmentId, threadId: props.threadId });
  const thread = Option.getOrNull(detail.data);
  const runs = thread?.waitingRuns;
  const messages = thread?.messages;
  const content = useMemo(
    () => (runs?.length && messages ? waitingRunContent(runs, messages) : null),
    [runs, messages],
  );
  const move = useAtomCommand(threadEnvironment.reorderQueuedRun, "reorder queued message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "cancel queued message");
  const edit = useAtomCommand(threadEnvironment.editQueuedRun, "edit queued message");
  const [draft, setDraft] = useState<{ runId: RunId; text: string; saving?: boolean } | null>(null);
  if (!runs?.length || !content) return null;
  const offline = !props.connected || detail.status !== "live";
  const editing = runs.some((run) => run.runId === draft?.runId);
  return (
    <ScrollView style={{ maxHeight: 120 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      {runs.map(({ runId, messageId }, index) => (
        <View key={runId} className="min-h-10 flex-row items-center gap-2 px-2">
          <Text className="text-xs text-foreground-muted">Queued {index + 1}</Text>
          {props.canEdit && draft?.runId === runId ? (
            <>
              <AppTextInput
                accessibilityLabel="Queued message text"
                className="flex-1 text-sm text-foreground"
                multiline
                editable={!draft.saving}
                value={draft.text}
                onChangeText={(text) => setDraft({ ...draft, text })}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Save queued edit"
                className="min-h-11 justify-center px-2 disabled:opacity-50"
                disabled={offline || draft.saving || !draft.text.trim()}
                onPress={async () => {
                  setDraft({ ...draft, saving: true });
                  const result = await edit({
                    environmentId: props.environmentId,
                    input: { threadId: props.threadId, runId, text: draft.text },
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
