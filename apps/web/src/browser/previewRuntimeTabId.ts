import type { ScopedThreadRef } from "@notcodex/contracts";

// Older servers issue the same sequential tab IDs independently. Only the
// desktop resources use the scoped key. Server requests keep their tab ID.
export function previewRuntimeTabId(thread: ScopedThreadRef, tabId: string): string {
  return JSON.stringify([thread.environmentId, thread.threadId, tabId]);
}
