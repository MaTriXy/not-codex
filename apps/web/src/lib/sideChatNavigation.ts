import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import type { ScopedThreadRef } from "@notcodex/contracts";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  useComposerDraftStore,
} from "../composerDraftStore";
import { getClientSettings } from "../hooks/useSettings";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { buildThreadRouteParams } from "../threadRoutes";

// Resolve at click time. A search hit for a particular message or a direct URL
// still opens the thread itself so its anchor and browser history remain valid.
export function openThreadRoute(ref: ScopedThreadRef, alternate = false) {
  const child = readThreadShell(ref);
  const parentId = child?.sideChatOf?.threadId;
  if (
    parentId &&
    parentId !== ref.threadId &&
    !child.archivedAt &&
    (getClientSettings().sideThreadOpenTarget === "panel") !== alternate
  ) {
    const parent = scopeThreadRef(ref.environmentId, parentId);
    const shell = readThreadShell(parent);
    if (shell && !shell.archivedAt && !shell.sideChatOf) {
      useRightPanelStore.getState().openSideChat(parent, ref.threadId);
      return buildThreadRouteParams(parent);
    }
  }
  // Explicitly choosing the parent returns to its composer. Keep the child
  // tab and its draft so moving back with the keyboard reuses the same tab.
  const panels = useRightPanelStore.getState();
  if (selectActiveRightPanelSurface(panels.byThreadKey, ref)?.kind === "side-chat") {
    panels.close(ref);
  }
  return buildThreadRouteParams(ref);
}

export function useSidebarNavigationKey(ref: ScopedThreadRef | null, visible: readonly string[]) {
  const childKey = useRightPanelStore((state) => {
    const active = selectActiveRightPanelSurface(state.byThreadKey, ref);
    return ref && active?.kind === "side-chat"
      ? scopedThreadKey(scopeThreadRef(ref.environmentId, active.threadId))
      : null;
  });
  // Starting every shortcut from the parent's URL would keep selecting the
  // same child. A hidden row cannot act as an anchor in a collapsed list.
  if (childKey && visible.includes(childKey)) return childKey;
  return ref ? scopedThreadKey(ref) : null;
}

// The composer clears its draft before the send reaches the server. Keep
// tracking this interval even if the user switches tabs and unmounts it.
const sending = new Map<string, number>();
export async function trackSideChatSend(ref: ScopedThreadRef, send: () => Promise<void>) {
  const key = scopedThreadKey(ref);
  sending.set(key, (sending.get(key) ?? 0) + 1);
  try {
    await send();
  } finally {
    const remaining = (sending.get(key) ?? 1) - 1;
    if (remaining === 0) sending.delete(key);
    else sending.set(key, remaining);
  }
}

export function canDiscardSideChat(parent: ScopedThreadRef, ref: ScopedThreadRef): boolean {
  const child = readThreadShell(ref);
  return (
    parent.environmentId === ref.environmentId &&
    child?.sideChatOf?.threadId === parent.threadId &&
    !child.archivedAt &&
    !child.latestTurn &&
    !child.session &&
    !sending.has(scopedThreadKey(ref)) &&
    !composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(ref)) &&
    countPreparingComposerImages(composerTargetKey(ref)) === 0
  );
}
