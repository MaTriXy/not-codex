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

// A plain UUID also covers attempts saved before we tracked the fork stage.
// Treat those as possibly sent. Only a fork marker permits a first send.
export function sideChatAttempt(
  parent: string,
  request: unknown,
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> = () => window.sessionStorage,
  previousRequest?: unknown,
) {
  const keyFor = (content: unknown) =>
    "notcodex:side-chat:" +
    Encoding.encodeHex(sha256(new TextEncoder().encode(JSON.stringify([parent, content]))));
  const read = (key: string) => {
    const value = pending.get(key);
    if (value) return value;
    try {
      return storage().getItem(key);
    } catch {
      return null;
    }
  };
  let key = keyFor(request);
  let stored = read(key);
  if (!stored && previousRequest !== undefined) {
    const previousKey = keyFor(previousRequest);
    const previous = read(previousKey);
    if (previous) {
      stored = previous;
      key = previousKey;
    }
  }
  const match = /^(fork:)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(stored ?? "");
  const token = match?.[2] ?? randomUUID();
  const needsConfirmation = !!match && !match[1];
  const save = (value: string) => {
    pending.set(key, value);
    try {
      storage().setItem(key, value);
    } catch {
      /* Retries in this window can still reuse the ID. */
    }
  };
  let current = needsConfirmation ? token : "fork:" + token;
  save(current);
  return {
    needsConfirmation,
    markSending() {
      if (pending.get(key) !== current || current === token) return false;
      current = token;
      save(current);
      return true;
    },
    threadId: ThreadId.make(token),
    forkId: CommandId.make("side-fork-" + token),
    sendId: CommandId.make("side-send-" + token),
    messageId: MessageId.make("side-message-" + token),
    confirm() {
      if (pending.get(key) !== current) return;
      pending.delete(key);
      try {
        if (storage().getItem(key) === current) storage().removeItem(key);
      } catch {
        /* The server also checks command receipts. */
      }
    },
  };
}
