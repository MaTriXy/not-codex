import { prepareTurnAttachments } from "../lib/attachmentUpload";
import {
  confirmThreadOutboxMessageQueued,
  threadOutboxRevision,
  updateThreadOutboxMessage,
  type QueuedThreadMessage,
} from "./thread-outbox";

// Wait for the originating write, then bind any uploaded IDs to the exact
// revision that owns the files. A concurrent edit wins even during a retry.
export async function prepareQueuedMessage(message: QueuedThreadMessage, editing: () => boolean) {
  if (!(await confirmThreadOutboxMessageQueued(message)) || editing()) return null;
  const revision = threadOutboxRevision(message.messageId);
  let current = message;
  const result = await prepareTurnAttachments({
    environmentId: message.environmentId,
    attachments: message.attachments,
    persistUploadedReferences: async (attachments) => {
      const updated = { ...message, attachments };
      if (editing() || !(await updateThreadOutboxMessage(updated, revision))) return "abandon";
      current = updated;
      return "persisted";
    },
  });
  if (
    result.status === "abandoned" ||
    !(await confirmThreadOutboxMessageQueued(current)) ||
    editing()
  )
    return null;
  return { message: current, attachments: result.attachments };
}
