import { waitingRunContent } from "@notcodex/client-runtime/state/threads";
import type { ModelSelection, OrchestrationThread, RunId } from "@notcodex/contracts";
import { PencilIcon, ArrowUpIcon, ArrowDownIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";

export function WaitingRuns({
  runs,
  messages,
  onCancel,
  onMove,
  onEdit,
  editModel,
  disabled,
}: {
  runs: NonNullable<OrchestrationThread["waitingRuns"]>;
  messages: OrchestrationThread["messages"];
  editModel?: ModelSelection | undefined;
  onEdit?:
    | ((runId: RunId, text: string, modelSelection?: ModelSelection) => Promise<boolean>)
    | undefined;
  onMove?: ((runId: RunId, beforeRunId: RunId | null) => void) | undefined;
  onCancel: ((runId: RunId) => void) | undefined;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<{
    runId: RunId;
    text: string;
    modelSelection?: ModelSelection | undefined;
    saving?: boolean;
  } | null>(null);
  const content = useMemo(() => waitingRunContent(runs, messages), [runs, messages]);
  const editing = runs.some((run) => run.runId === draft?.runId);
  return (
    <ol
      className="mx-2 mb-1 max-h-28 overflow-y-auto rounded-xl border border-border/60 bg-background px-2 py-1 text-xs"
      aria-label="Queued messages"
    >
      {runs.map(({ runId, messageId }, index) => (
        <li key={runId} className="flex items-center gap-2 py-0.5">
          <span className="shrink-0 text-muted-foreground">Queued {index + 1}</span>
          {onEdit && draft?.runId === runId ? (
            <>
              <div className="min-w-0 flex-1">
                <textarea
                  aria-label="Queued message text"
                  rows={2}
                  className="block w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-foreground"
                  value={draft.text}
                  disabled={draft.saving}
                  onChange={(e) => setDraft({ ...draft, text: e.currentTarget.value })}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Escape" && !draft.saving) setDraft(null);
                  }}
                />
                {editModel && (
                  <label className="mt-1 flex min-w-0 items-center gap-1 text-muted-foreground">
                    <input
                      type="checkbox"
                      aria-label={`Use ${(draft.modelSelection ?? editModel).model} for this queued message`}
                      checked={draft.modelSelection !== undefined}
                      disabled={draft.saving}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          modelSelection: event.currentTarget.checked ? editModel : undefined,
                        })
                      }
                    />
                    <span className="truncate">
                      Use {(draft.modelSelection ?? editModel).model}
                    </span>
                  </label>
                )}
              </div>
              <button
                type="button"
                aria-label="Save queued edit"
                className="text-primary disabled:opacity-40"
                disabled={disabled || draft.saving || !draft.text.trim()}
                onClick={async () => {
                  setDraft({ ...draft, saving: true });
                  const saved =
                    editModel && draft.modelSelection
                      ? await onEdit(runId, draft.text, draft.modelSelection)
                      : await onEdit(runId, draft.text);
                  setDraft((current) =>
                    current?.runId === runId ? (saved ? null : draft) : current,
                  );
                }}
              >
                Save
              </button>
              <button
                type="button"
                aria-label="Discard queued edit"
                disabled={draft.saving}
                onClick={() => setDraft(null)}
              >
                Discard
              </button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate">
                {content.get(messageId)?.label ?? "Message"}
              </span>
              {onEdit && content.has(messageId) ? (
                <button
                  type="button"
                  title="Edit queued message"
                  aria-label={`Edit queued message ${index + 1}`}
                  disabled={disabled || editing}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                  onClick={() => setDraft({ runId, text: content.get(messageId)!.text })}
                >
                  <PencilIcon className="size-3.5" aria-hidden="true" />
                </button>
              ) : null}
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
            </>
          )}
        </li>
      ))}
    </ol>
  );
}
