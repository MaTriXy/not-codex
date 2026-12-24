import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

// The CLI adds these fields to the SDK stream. Some versions echo one UUID,
// others echo every prompt coalesced into the same reply.
function promptIds(message: SDKMessage): readonly string[] {
  const ids: unknown = Reflect.get(message, "user_message_uuids");
  if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === "string");
  const id: unknown = Reflect.get(message, "user_message_uuid");
  return typeof id === "string" ? [id] : [];
}

export function makeClaudeSteerReceipts() {
  const pending = new Map<string, { id: string; direct: boolean }>();
  const read = new Set<string>();
  const discarded = new Set<string>();
  let held: SDKResultMessage | undefined;
  let closed = false;
  let steered = false;
  // The adapter serializes sends. A turn can finish while its next
  // prompt is loading attachments or waiting for a model change.
  let preparing: string | undefined;

  const observe = (message: SDKMessage) => {
    if (closed || !pending.size || Reflect.get(message, "parent_tool_use_id")) return;
    const type: unknown = Reflect.get(message, "type");
    if (type === "command_lifecycle") {
      const uuid: unknown = Reflect.get(message, "command_uuid");
      if (typeof uuid !== "string") return;
      const id = pending.get(uuid)?.id;
      if (!id) return;
      const state: unknown = Reflect.get(message, "state");
      if (state === "started") {
        read.add(id);
        held = undefined;
      } else if (state === "cancelled" || state === "discarded" || state === "refused")
        discarded.add(id);
      else return;
      pending.delete(uuid);
      if (!pending.size && held) {
        const result = held;
        held = undefined;
        return result;
      }
    } else {
      for (const uuid of promptIds(message)) {
        const entry = pending.get(uuid);
        if (entry) {
          read.add(entry.id);
          pending.delete(uuid);
          held = undefined;
        }
      }
    }
  };

  return {
    observe,
    prepare(messageId: string) {
      if (closed || preparing !== undefined) return;
      preparing = messageId;
      return {
        reportedUnread: () => closed && preparing === messageId,
        release: () => {
          if (preparing === messageId) preparing = undefined;
        },
      };
    },
    priority(): "direct" | "delayed" | undefined {
      if (closed || !pending.size) return;
      for (const message of pending.values()) if (message.direct) return "direct";
      return "delayed";
    },
    offer(uuid: string, messageId: string, direct: boolean, enqueue: () => boolean) {
      if (closed || pending.has(uuid)) return false;
      pending.set(uuid, { id: messageId, direct });
      if (enqueue()) {
        preparing = undefined;
        steered = true;
        return true;
      }
      pending.delete(uuid);
      return false;
    },
    // Claude aborts the current segment to process a follow-up. A prompt
    // echo can remove its receipt before that abort arrives. Keep the
    // marker for the whole turn, including across held results.
    continuesAfterAbort(result: SDKResultMessage) {
      if (
        closed ||
        !steered ||
        (result.terminal_reason !== "aborted_streaming" &&
          result.terminal_reason !== "aborted_tools")
      )
        return false;
      held = undefined;
      return true;
    },
    // The next Claude reply can belong to this same Not Codex turn. Older
    // CLIs without echoes cannot promise a later result. Never resend a
    // prompt just because the result lacks the newer confirmation fields.
    hold(result: SDKResultMessage) {
      if (closed || !pending.size || !promptIds(result).length) return false;
      held = result;
      return true;
    },
    close(completed: boolean) {
      closed = true;
      // After Stop or failure, unconfirmed messages produce a warning only.
      const unread = [
        ...discarded,
        ...(preparing === undefined ? [] : [preparing]),
        ...(!completed ? Array.from(pending.values(), (message) => message.id) : []),
      ];
      return {
        ...(read.size ? { readSteerIds: [...read] } : {}),
        ...(unread.length ? { unreadSteerIds: unread } : {}),
      };
    },
  };
}
