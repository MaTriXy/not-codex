import {
  type RuntimeSubagent,
  subagentStopNotice,
  subagentStopInput,
  canStopSubagent,
} from "@notcodex/client-runtime/state/subagentRuntime";
import type {
  EnvironmentId,
  EventId,
  ThreadId,
  LinkedHistoryCursor,
  LinkedTaskOutputInput,
} from "@notcodex/contracts";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  linkedOutputTarget,
  linkedHistoryLabel,
  linkedViewModel,
} from "@notcodex/client-runtime/state/orchestration";
import { Alert, Modal, Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/AppText";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

export type StoppableAgent = RuntimeSubagent & { readonly stopLaunchId: EventId };
interface Target {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}

function StopButton({ agent, threadId, environmentId }: Target & { agent: StoppableAgent }) {
  const stop = useAtomCommand(orchestrationEnvironment.stopSubagent, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const title = agent.workflowName ?? agent.title;
  const send = async () => {
    setPending(true);
    try {
      const result = await stop({
        environmentId,
        input: subagentStopInput(threadId, agent),
      });
      const message = subagentStopNotice(result._tag === "Success" ? result.value : undefined);
      if (message) Alert.alert(title, message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Stop " + title}
      disabled={pending}
      accessibilityState={{ busy: pending, disabled: pending }}
      onPress={() =>
        Alert.alert("Stop " + title + "?", "The parent thread will keep running.", [
          { text: "Cancel", style: "cancel" },
          { text: "Stop", style: "destructive", onPress: () => void send() },
        ])
      }
      className="mr-2 min-h-11 max-w-56 justify-center rounded-full bg-card px-3"
    >
      <Text numberOfLines={1} className="text-xs font-medium text-foreground">
        {pending ? "Stopping " : "Stop "}
        {title}
      </Text>
    </Pressable>
  );
}

function TaskLabel({ agent }: { agent: RuntimeSubagent }) {
  return (
    <>
      {" "}
      <Text numberOfLines={1} className="text-xs font-medium text-foreground">
        {agent.title}
      </Text>
      <Text numberOfLines={1} className="text-xs text-muted-foreground">
        {agent.delegatedEnvironmentLabel ? agent.delegatedEnvironmentLabel + " · " : ""}
        {agent.progress ?? agent.status}
      </Text>
    </>
  );
}

function LinkedOutputSheet({
  environmentId,
  input,
  agent,
  onClose,
}: {
  environmentId: EnvironmentId;
  input: LinkedTaskOutputInput;
  agent: RuntimeSubagent;
  onClose: () => void;
}) {
  const [cursors, setCursors] = useState<readonly LinkedHistoryCursor[]>([]);
  const history = cursors.at(-1);
  const result = useAtomValue(
    orchestrationEnvironment.linkedTaskOutput({
      environmentId,
      input: history ? { ...input, history } : input,
    }),
  );
  const output = linkedViewModel(
    result._tag === "Success" ? result.value : result._tag === "Initial" ? undefined : null,
    cursors,
  );
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-background pt-safe">
        <View className="flex-row items-center gap-3 border-b border-border px-4 py-3">
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="font-semibold text-foreground">
              {agent.title}
            </Text>
            <Text numberOfLines={1} className="text-xs text-muted-foreground">
              {agent.delegatedEnvironmentLabel} · Read only
              {output.status ? " · " + output.status : ""}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            className="min-h-11 justify-center px-2"
          >
            <Text className="font-medium text-foreground">Done</Text>
          </Pressable>
        </View>
        {output.actions.length > 0 && (
          <View className="flex-row flex-wrap border-b border-border px-2">
            {output.actions.map((action) => (
              <Pressable
                key={action.label}
                accessibilityRole="button"
                onPress={() => setCursors(action.cursors)}
                className="min-h-11 justify-center px-3"
              >
                <Text className="font-medium text-foreground">{action.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <ScrollView
          key={cursors.length}
          className="flex-1 px-4"
          contentContainerClassName="pb-safe"
        >
          {output.text && (
            <Text selectable className="pt-4 pb-8 text-base text-foreground">
              {output.text}
            </Text>
          )}
          {output.items.map((item) => (
            <View key={item.id} className="gap-1 border-b border-border py-3">
              <Text className="text-xs font-medium text-muted-foreground">
                {linkedHistoryLabel(item)}
              </Text>
              <Text selectable className="text-base text-foreground">
                {item.text}
              </Text>
            </View>
          ))}
          {output.truncated && (
            <Text className="pb-8 text-sm text-muted-foreground">
              Showing the first 16,000 characters.
            </Text>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

export function SubagentControls({
  previewLinkedTask,
  agents,
  onOpenTask,
  ...target
}: Target & {
  agents: ReadonlyArray<RuntimeSubagent>;
  previewLinkedTask?: ((id: EnvironmentId) => boolean) | undefined;
  onOpenTask?: ((id: ThreadId, environmentId?: EnvironmentId) => void) | undefined;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const selected = preview ? agents.find((agent) => agent.id === preview) : undefined;
  const input = selected ? linkedOutputTarget(target.threadId, selected) : null;
  return (
    <>
      {selected && input && previewLinkedTask?.(input.environmentId) && (
        <LinkedOutputSheet
          environmentId={target.environmentId}
          agent={selected}
          input={input}
          onClose={() => setPreview(null)}
        />
      )}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="mx-3 mb-1 grow-0"
        keyboardShouldPersistTaps="handled"
      >
        {agents.map((agent) => (
          <View key={agent.id} className="flex-row items-center">
            {agent.delegatedEnvironmentId && !agent.delegatedThreadId ? (
              <View className="mr-2 min-h-11 max-w-60 justify-center rounded-xl bg-card px-3">
                <TaskLabel agent={agent} />
              </View>
            ) : agent.delegatedThreadId && onOpenTask && !agent.archived ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  "Open task " +
                  agent.title +
                  (agent.delegatedEnvironmentLabel ? " on " + agent.delegatedEnvironmentLabel : "")
                }
                onPress={() =>
                  agent.delegatedEnvironmentId && previewLinkedTask?.(agent.delegatedEnvironmentId)
                    ? setPreview(agent.id)
                    : onOpenTask(agent.delegatedThreadId!, agent.delegatedEnvironmentId)
                }
                className="mr-2 min-h-11 max-w-60 justify-center rounded-xl bg-card px-3"
              >
                <TaskLabel agent={agent} />
              </Pressable>
            ) : null}
            {canStopSubagent(agent) ? (
              <StopButton key={agent.stopLaunchId} agent={agent} {...target} />
            ) : null}
          </View>
        ))}
      </ScrollView>
    </>
  );
}
