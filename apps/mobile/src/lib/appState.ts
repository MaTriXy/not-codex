import { useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState } from "react-native";

type Listener = () => void;

export function subscribeAppState(onChange: Listener): () => void {
  const subscription = AppState.addEventListener("change", () => onChange());
  return () => subscription.remove();
}

export function isAppActive(): boolean {
  return AppState.currentState === "active";
}

export function useAppActive(): boolean {
  return useSyncExternalStore(subscribeAppState, isAppActive);
}

// Null until the native seed resolves; read as reduced so animated consumers
// never start motion a reduce-motion user has turned off.
let reduceMotionEnabled: boolean | null = null;
const reduceMotionListeners = new Set<Listener>();
let observingReduceMotion = false;

function setReduceMotionEnabled(next: boolean) {
  if (next === reduceMotionEnabled) return;
  reduceMotionEnabled = next;
  for (const listener of reduceMotionListeners) listener();
}

export function subscribeReduceMotion(onChange: Listener): () => void {
  reduceMotionListeners.add(onChange);
  // The native listener outlives its subscribers so the value stays current between them. Dropping
  // it made every thread open start from unknown and re-render each feed row when the seed landed.
  if (!observingReduceMotion) {
    observingReduceMotion = true;
    AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotionEnabled);
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotionEnabled, () => undefined);
  }
  return () => {
    reduceMotionListeners.delete(onChange);
  };
}

export function readReduceMotionEnabled(): boolean {
  return reduceMotionEnabled ?? true;
}

export function useReduceMotionEnabled(): boolean {
  return useSyncExternalStore(subscribeReduceMotion, readReduceMotionEnabled);
}
