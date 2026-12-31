import {
  waitingRunContent,
  waitingRunEdit,
  type WaitingQueueControls,
  type WaitingRunEdit,
} from "@notcodex/client-runtime/state/threads";
import { waitingTurnHint } from "@notcodex/shared/waitingRuns";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@notcodex/contracts";
import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationThread,
  RunId,
} from "@notcodex/contracts";
import { PencilIcon, ArrowUpIcon, ArrowDownIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";

export function WaitingRuns({
  runs,
  messages,
  controls,
  onCancel,
  onMove,
  onEdit,
  editModel,
  editAttachments,
  disabled,
}: {
  runs: NonNullable<OrchestrationThread["waitingRuns"]>;
  messages: OrchestrationThread["messages"];
  editAttachments?: readonly ChatAttachment[] | undefined;
  editModel?: ModelSelection | undefined;
  onEdit?: ((edit: WaitingRunEdit) => Promise<boolean>) | undefined;
  onMove?: ((runId: RunId, beforeRunId: RunId | null) => void) | undefined;
  controls?: WaitingQueueControls | undefined;
  onCancel: ((runId: RunId) => void) | undefined;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<
    | (Omit<WaitingRunEdit, "attachments"> & {
        attachments?: readonly ChatAttachment[];
        saving?: boolean;
      })
    | null
  >(null);
  const provider = controls?.kind === "hold" ? controls.steerProvider : undefined;
  const content = useMemo(
    () => waitingRunContent(runs, messages, provider),
    [runs, messages, provider],
  );
  const target = runs.find((run) => run.runId === draft?.runId);
  const editing = target !== undefined;
  const currentFiles = target ? (content.get(target.messageId)?.attachments ?? []) : [];
  const files = draft?.attachments ?? currentFiles;
  const editInput =
    draft && target
      ? waitingRunEdit(draft, currentFiles, editAttachments !== undefined, !!editModel)
      : null;
  const renderWaitHint = (messageId: string, index: number) => {
    const hint = waitingTurnHint(content.get(messageId)?.steerBlock, index);
    return hint ? (
      <span className="max-w-[45%] truncate text-muted-foreground" title={hint}>
        {hint}
      </span>
    ) : null;
  };
  return (
    <ol
      className={`mx-2 mb-1 overflow-y-auto rounded-xl border border-border/60 bg-background px-2 py-1 text-xs ${editing ? "max-h-56" : "max-h-28"}`}
      aria-label="Queued messages"
    >
      {controls && (
        <li className="flex items-center justify-between gap-2 py-1 text-muted-foreground">
          {controls.kind === "hold" ? "Keep queued messages when stopping" : "Queue paused"}
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 text-foreground hover:bg-accent disabled:opacity-40"
            aria-label={controls.kind === "hold" ? "Stop and hold" : "Resume queue"}
            disabled={disabled || editing}
            onClick={controls.kind === "hold" ? controls.hold : controls.resume}
          >
            {controls.kind === "hold" ? "Stop and hold" : "Resume queue"}
          </button>
        </li>
      )}
      {runs.map(({ runId, messageId, queueHeld }, index) => (
        <li key={runId} className="flex items-center gap-2 py-0.5">
          <span className="shrink-0 text-muted-foreground">
            {queueHeld ? "Held" : "Queued"} {index + 1}
          </span>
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
                {editAttachments && (
                  <div className="mt-1 flex flex-col items-start gap-1 text-muted-foreground">
                    {files.map((file, i) => (
                      <button
                        type="button"
                        key={file.id}
                        className="max-w-full truncate hover:text-foreground"
                        aria-label={`Remove ${file.name}`}
                        disabled={draft.saving}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            attachments: files.filter((_, index) => i !== index),
                          })
                        }
                      >
                        × {file.name}
                      </button>
                    ))}
                    {files.length < PROVIDER_SEND_TURN_MAX_ATTACHMENTS &&
                      (editAttachments.length ? (
                        editAttachments.map((file) =>
                          files.some((existing) => existing.id === file.id) ? null : (
                            <button
                              type="button"
                              key={file.id}
                              className="max-w-full truncate text-primary"
                              disabled={draft.saving}
                              aria-label={`Add ${file.name} from composer`}
                              onClick={() => setDraft({ ...draft, attachments: [...files, file] })}
                            >
                              + {file.name} from composer
                            </button>
                          ),
                        )
                      ) : (
                        <span>Attach files in the composer to add them here.</span>
                      ))}
                  </div>
                )}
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
                disabled={disabled || draft.saving || !editInput}
                onClick={async () => {
                  if (!editInput) return;
                  setDraft({ ...draft, saving: true });
                  const saved = await onEdit(editInput);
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
              {controls?.kind === "hold" &&
                controls.steer &&
                !queueHeld &&
                content.get(messageId)?.steerable && (
                  <button
                    type="button"
                    aria-label={`Steer with queued message ${index + 1}`}
                    title="Send to the current turn without interrupting it"
                    disabled={disabled || editing}
                    className="shrink-0 rounded-md px-1 py-1 text-primary hover:bg-accent disabled:opacity-40"
                    onClick={() => controls.steer?.(runId)}
                  >
                    Steer
                  </button>
                )}
              {controls?.kind === "hold" && controls.steer && !queueHeld
                ? renderWaitHint(messageId, index)
                : null}
              {controls?.kind === "resume" && (
                <button
                  type="button"
                  aria-label={`Send queued message ${index + 1} first`}
                  title="Send first and resume the queue"
                  disabled={disabled || editing}
                  className="shrink-0 rounded-md px-1 py-1 text-primary hover:bg-accent disabled:opacity-40"
                  onClick={() => controls.start(runId)}
                >
                  Send first
                </button>
              )}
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
