import type { PreviewAutomationOpenInput, PreviewSessionSnapshot } from "@notcodex/contracts";
import { useBrowserSurfaceStore } from "../../browser/browserSurfaceStore";

export function previewAutomationOpenNeedsOverlay(
  input: PreviewAutomationOpenInput,
  snapshot: PreviewSessionSnapshot,
): boolean {
  return input.url !== undefined || snapshot.navStatus._tag !== "Idle";
}

// Background automation can render a webview before its panel is actually shown.
export async function waitForPreviewReveal(tabId: string, remainingMs: number): Promise<void> {
  if (remainingMs <= 0 || useBrowserSurfaceStore.getState().byTabId[tabId]?.visible) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, Math.min(remainingMs, 3000));
    const unsubscribe = useBrowserSurfaceStore.subscribe((state) => {
      if (state.byTabId[tabId]?.visible) finish();
    });
  });
}
