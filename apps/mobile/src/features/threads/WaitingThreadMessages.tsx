import { waitingRunLabels } from "@notcodex/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@notcodex/contracts";
import * as Option from "effect/Option";
import { useMemo } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { useThreadDetail } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";

export function WaitingThreadMessages(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  canCancel: boolean;
  canMove: boolean;
  connected: boolean;
}) {
  const detail = useThreadDetail({ environmentId: props.environmentId, threadId: props.threadId });
  const thread = Option.getOrNull(detail.data);
  const runs = thread?.waitingRuns;
  const messages = thread?.messages;
  const labels = useMemo(
    () => (runs?.length && messages ? waitingRunLabels(runs, messages) : null),
    [runs, messages],
  );
  const move = useAtomCommand(threadEnvironment.reorderQueuedRun, "reorder queued message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "cancel queued message");
  if (!runs?.length || !labels) return null;
  return (
    <ScrollView style={{ maxHeight: 120 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      {runs.map(({ runId, messageId }, index) => (
        <View key={runId} className="min-h-10 flex-row items-center gap-2 px-2">
          <Text className="text-xs text-foreground-muted">Queued {index + 1}</Text>
          <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
            {labels.get(messageId) ?? "Message"}
          </Text>
          {props.canMove && index > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move queued message ${index + 1} up`}
              className="min-h-11 justify-center px-2 disabled:opacity-50"
              disabled={!props.connected || detail.status !== "live"}
              onPress={() =>
                void move({
                  environmentId: props.environmentId,
                  input: { threadId: props.threadId, runId, beforeRunId: runs[index - 1]!.runId },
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
              disabled={!props.connected || detail.status !== "live"}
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
        </View>
      ))}
    </ScrollView>
  );
}
