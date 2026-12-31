import { useSyncExternalStore } from "react";

/** True while the user can be looking at this window: it is shown and has focus. */
export function isDocumentActive(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

function subscribe(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  window.addEventListener("focus", onChange);
  window.addEventListener("blur", onChange);
  return () => {
    document.removeEventListener("visibilitychange", onChange);
    window.removeEventListener("focus", onChange);
    window.removeEventListener("blur", onChange);
  };
}

const subscribeNever = () => () => {};
const inactive = () => false;

/**
 * Live {@link isDocumentActive}. Pass `enabled: false` to always read false
 * without listening, so a list can ask for its one open row only.
 */
export function useDocumentActive(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeNever,
    enabled ? isDocumentActive : inactive,
    inactive,
  );
}
