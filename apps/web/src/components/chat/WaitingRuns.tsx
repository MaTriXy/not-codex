import type { OrchestrationThread, RunId } from "@notcodex/contracts";
import { XIcon } from "lucide-react";
import { useMemo } from "react";

export function WaitingRuns({
  runs,
  messages,
  onCancel,
  disabled,
}: {
  runs: NonNullable<OrchestrationThread["waitingRuns"]>;
  messages: OrchestrationThread["messages"];
  onCancel: ((runId: RunId) => void) | undefined;
  disabled: boolean;
}) {
  const labels = useMemo(() => {
    const remaining = new Set(runs.map((run) => run.messageId));
    const result = new Map<string, string>();
    for (let index = messages.length - 1; index >= 0 && remaining.size; index--) {
      const message = messages[index];
      if (message && remaining.delete(message.id)) {
        result.set(message.id, message.text.trim() || message.attachments?.[0]?.name || "Message");
      }
    }
    return result;
  }, [messages, runs]);
  return (
    <ol
      className="mx-2 mb-1 max-h-28 overflow-y-auto rounded-xl border border-border/60 bg-background px-2 py-1 text-xs"
      aria-label="Queued messages"
    >
      {runs.map(({ runId, messageId }, index) => (
        <li key={runId} className="flex items-center gap-2 py-0.5">
          <span className="shrink-0 text-muted-foreground">Queued {index + 1}</span>
          <span className="min-w-0 flex-1 truncate">{labels.get(messageId) ?? "Message"}</span>
          {onCancel ? (
            <button
              type="button"
              aria-label={`Cancel queued message ${index + 1}`}
              title="Cancel queued message"
              className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
              disabled={disabled}
              onClick={() => onCancel(runId)}
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
