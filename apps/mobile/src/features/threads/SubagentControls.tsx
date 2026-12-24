import {
  type RuntimeSubagent,
  subagentStopNotice,
} from "@notcodex/client-runtime/state/subagentRuntime";
import type { EnvironmentId, EventId, ThreadId } from "@notcodex/contracts";
import { useState } from "react";
import { Alert, Pressable, ScrollView } from "react-native";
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
        input: { threadId, taskId: agent.id, launchId: agent.stopLaunchId },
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

export function SubagentControls({
  agents,
  ...target
}: Target & { agents: ReadonlyArray<StoppableAgent> }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="mx-3 mb-1 grow-0"
      keyboardShouldPersistTaps="handled"
    >
      {agents.map((agent) => (
        <StopButton key={agent.stopLaunchId} agent={agent} {...target} />
      ))}
    </ScrollView>
  );
}
