/**
 * Module-level handle to the desktop preview bridge.
 *
 * Resolved once at import time so React hooks don't pay for repeated
 * `window.desktopBridge?.preview` lookups on every render. `null` on the web
 * build where there's no Electron host.
 */
const nativePreviewBridge =
  typeof window === "undefined" ? null : (window.desktopBridge?.preview ?? null);

// Reloading a lost guest needs a new element before Electron can receive commands.
export const guestReloads = new Map<string, () => boolean>();

export const previewBridge = nativePreviewBridge
  ? {
      ...nativePreviewBridge,
      refresh: async (tabId: string) => {
        if (!guestReloads.get(tabId)?.()) await nativePreviewBridge.refresh(tabId);
      },
      hardReload: async (tabId: string) => {
        if (!guestReloads.get(tabId)?.()) await nativePreviewBridge.hardReload(tabId);
      },
    }
  : null;
