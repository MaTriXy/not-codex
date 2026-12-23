import { sha256 } from "@noble/hashes/sha2";
import * as Encoding from "effect/Encoding";
import { CommandId, MessageId, ThreadId } from "@notcodex/contracts";

export function parseSideChatCommand(
  text: string,
  providerCommands?: ReadonlyArray<{ readonly name: string }>,
) {
  const match = /^\/(?:side|btw)(?:\s+|$)/i.exec(text.trim());
  if (!match) return null;
  const name = match[0].trim().slice(1).toLowerCase();
  if (providerCommands?.some((command) => command.name.toLowerCase() === name)) return null;
  return text.trim().slice(match[0].length);
}

export const quoteSideChatReply = (text: string) =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => "> " + line)
    .join("\n");

export interface SideChatStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type SideChatAttempt = ReturnType<ReturnType<typeof makeSideChatAttempts>>;

export function makeSideChatAttempts(
  randomUUID: () => string,
  defaultStorage: () => SideChatStorage,
  requirePersistence = false,
) {
  const pending = new Map<string, string>();

  // A plain UUID also covers attempts saved before we tracked the fork stage.
  // Treat those as possibly sent. Only a fork marker permits a first send.
  return function sideChatAttempt(
    parent: string,
    request: unknown,
    storage: () => SideChatStorage = defaultStorage,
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
      } catch (error) {
        if (requirePersistence) throw error;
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
      try {
        storage().setItem(key, value);
      } catch (error) {
        if (requirePersistence) throw error;
      }
      pending.set(key, value);
    };
    let current = needsConfirmation ? token : "fork:" + token;
    save(current);
    return {
      needsConfirmation,
      reused: !!match,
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
  };
}
