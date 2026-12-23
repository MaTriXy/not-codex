import { sha256 } from "@noble/hashes/sha2";
import * as Encoding from "effect/Encoding";
import { CommandId, MessageId, ThreadId } from "@notcodex/contracts";
import { randomUUID } from "./utils";

export function parseSideChatCommand(text: string) {
  const match = /^\/(?:side|btw)(?:\s+|$)/i.exec(text.trim());
  return match ? text.trim().slice(match[0].length) : null;
}

export const quoteSideChatReply = (text: string) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => "> " + line)
    .join("\n");

const pending = new Map<string, string>();

// Save only a content digest and random identifier. A lost acknowledgement
// must replay both commands with the same IDs, including after a page reload.
export function sideChatAttempt(
  parent: string,
  request: unknown,
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => window.sessionStorage,
) {
  const key =
    "notcodex:side-chat:" +
    Encoding.encodeHex(sha256(new TextEncoder().encode(JSON.stringify([parent, request]))));
  let id = pending.get(key);
  try {
    id ??= storage().getItem(key) ?? undefined;
  } catch {
    /* Storage can be disabled. */
  }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) id = randomUUID();
  const token = id;
  pending.set(key, token);
  try {
    storage().setItem(key, token);
  } catch {
    /* Retries in this window can still reuse the ID. */
  }
  return {
    threadId: ThreadId.make(token),
    forkId: CommandId.make("side-fork-" + token),
    sendId: CommandId.make("side-send-" + token),
    messageId: MessageId.make("side-message-" + token),
    confirm() {
      if (pending.get(key) !== token) return;
      pending.delete(key);
      try {
        if (storage().getItem(key) === token) storage().removeItem(key);
      } catch {
        /* The server also checks command receipts. */
      }
    },
  };
}
