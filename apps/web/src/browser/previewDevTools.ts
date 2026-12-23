import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { scopedThreadKey } from "@notcodex/client-runtime/environment";
import type { ScopedThreadRef } from "@notcodex/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/unstable/reactivity";
import { previewBridge } from "~/components/preview/previewBridge";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells, environmentThreads } from "~/state/threads";

const watchers = new Map<string, () => void>();

export function forgetDesktopTabDevTools(tabId: string) {
  watchers.get(tabId)?.();
  watchers.delete(tabId);
}

// Unlisted rows can still be live. Read the detail status only for these threads.
function threadClosed(ref: ScopedThreadRef) {
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (shell) return shell.archivedAt !== null || shell.settledOverride === "settled";
    const result = get(environmentThreads.stateAtom(ref.environmentId, ref.threadId));
    return Option.getOrNull(AsyncResult.value(result))?.status === "deleted";
  });
}

export async function toggleDesktopTabDevTools(
  ref: ScopedThreadRef,
  serverTabId: string,
): Promise<void> {
  const tabId = previewRuntimeTabId(ref, serverTabId);
  if (!previewBridge) return;
  const bridge = previewBridge;
  if (!watchers.has(tabId)) {
    const close = () => {
      forgetDesktopTabDevTools(tabId);
      void bridge.closeDevTools?.(tabId).catch(() => undefined);
    };
    const key = scopedThreadKey(ref);
    const stopPanel = useRightPanelStore.subscribe((state, previous) => {
      const panel = state.byThreadKey[key];
      if (panel === previous.byThreadKey[key]) return;
      if (
        !panel?.isOpen ||
        !panel.surfaces.some(
          (surface) => surface.kind === "preview" && surface.resourceId === serverTabId,
        )
      )
        close();
    });
    const closedAtom = threadClosed(ref);
    if (appAtomRegistry.get(closedAtom)) {
      stopPanel();
      return;
    }
    const stopThread = appAtomRegistry.subscribe(closedAtom, (closed) => {
      if (closed) close();
    });
    watchers.set(tabId, () => {
      stopPanel();
      stopThread();
    });
  }
  try {
    await bridge.openDevTools(tabId);
  } catch (error) {
    forgetDesktopTabDevTools(tabId);
    throw error;
  }
}
