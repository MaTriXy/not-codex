import { useEffect, useRef } from "react";

import { useDocumentActive } from "../lib/documentActivity";
import { useUiStateStore } from "../uiStateStore";

/**
 * Records that the user read the open thread's latest completed turn, but only
 * while the window is visible and focused. A run that ends while the user is
 * away stays "Done" until they come back.
 */
export function useMarkThreadRead(input: {
  readonly threadKey: string | null;
  readonly latestTurn:
    | { readonly requestedAt: string; readonly completedAt: string | null }
    | null
    | undefined;
}): void {
  const { threadKey } = input;
  const requestedAt = input.latestTurn?.requestedAt ?? null;
  const completedAt = input.latestTurn?.completedAt ?? null;
  const documentActive = useDocumentActive();
  // Each completion is read once per opened thread. Without this, returning to
  // the window would undo an explicit "Mark unread" on the open thread.
  const lastReadRef = useRef<string | null>(null);

  // Opening another thread ends the reading, even one with nothing to read yet.
  useEffect(() => {
    lastReadRef.current = null;
  }, [threadKey]);

  useEffect(() => {
    if (threadKey === null || !documentActive) return;
    const { markThreadVisited, threadLastVisitedAtById } = useUiStateStore.getState();
    if (completedAt === null) {
      // A thread without any recorded visit counts as read. Record one now, or
      // a first run that ends while the user is away would never show "Done".
      if (requestedAt !== null && threadLastVisitedAtById[threadKey] === undefined) {
        markThreadVisited(threadKey, requestedAt);
      }
      return;
    }
    if (lastReadRef.current === completedAt) return;
    lastReadRef.current = completedAt;
    markThreadVisited(threadKey, completedAt);
  }, [completedAt, documentActive, requestedAt, threadKey]);
}
