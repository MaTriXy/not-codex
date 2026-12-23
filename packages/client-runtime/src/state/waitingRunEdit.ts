import { hasDuplicateQueuedAttachments } from "@notcodex/shared/waitingRuns";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS, type ChatAttachment } from "@notcodex/contracts";
import type { EditQueuedRunInput } from "../operations/commands.ts";

export type WaitingRunEdit = Omit<EditQueuedRunInput, "commandId" | "threadId">;

// Omitting the list preserves the admitted files, including edits made on other
// devices. A file-only edit must send its list to satisfy the wire contract.
export function waitingRunEdit(
  draft: WaitingRunEdit,
  current: readonly ChatAttachment[],
  canEditAttachments: boolean,
  canEditModel = true,
): WaitingRunEdit | null {
  if (draft.modelSelection && !canEditModel) return null;
  const attachments = draft.attachments ?? (draft.text.trim() ? undefined : current);
  if (attachments) {
    if (
      !canEditAttachments ||
      attachments.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS ||
      (!draft.text.trim() && !attachments.length)
    )
      return null;
    if (hasDuplicateQueuedAttachments(attachments)) return null;
  }
  return {
    runId: draft.runId,
    text: draft.text,
    ...(draft.modelSelection ? { modelSelection: draft.modelSelection } : {}),
    ...(attachments ? { attachments } : {}),
  };
}
