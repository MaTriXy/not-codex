import { waitingRunLabels } from "@notcodex/client-runtime/state/threads";
import type { OrchestrationThread, RunId } from "@notcodex/contracts";
import { ArrowUpIcon, ArrowDownIcon, XIcon } from "lucide-react";
import { useMemo } from "react";

export function WaitingRuns({
  runs,
  messages,
  onCancel,
  onMove,
  disabled,
}: {
  runs: NonNullable<OrchestrationThread["waitingRuns"]>;
  messages: OrchestrationThread["messages"];
  onMove?: ((runId: RunId, beforeRunId: RunId | null) => void) | undefined;
  onCancel: ((runId: RunId) => void) | undefined;
  disabled: boolean;
}) {
  const labels = useMemo(() => waitingRunLabels(runs, messages), [runs, messages]);
  return (
    <ol
      className="mx-2 mb-1 max-h-28 overflow-y-auto rounded-xl border border-border/60 bg-background px-2 py-1 text-xs"
      aria-label="Queued messages"
    >
      {runs.map(({ runId, messageId }, index) => (
        <li key={runId} className="flex items-center gap-2 py-0.5">
          <span className="shrink-0 text-muted-foreground">Queued {index + 1}</span>
          <span className="min-w-0 flex-1 truncate">{labels.get(messageId) ?? "Message"}</span>
          {onMove && runs.length > 1 ? (
            <>
              <button
                type="button"
                title="Move up"
                aria-label={`Move queued message ${index + 1} up`}
                disabled={disabled || index === 0}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                onClick={() => onMove(runId, runs[index - 1]!.runId)}
              >
                <ArrowUpIcon className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                title="Move down"
                aria-label={`Move queued message ${index + 1} down`}
                disabled={disabled || index === runs.length - 1}
                className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                onClick={() => onMove(runId, runs[index + 2]?.runId ?? null)}
              >
                <ArrowDownIcon className="size-3.5" aria-hidden="true" />
              </button>
            </>
          ) : null}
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
