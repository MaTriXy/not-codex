import { useState } from "react";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import {
  advanceHeldActivity,
  startHeldActivity,
  type HeldActivity,
  type LiveActivity,
} from "./heldActivity.logic";

/** Keeps each live tool label readable, with one timer and only while a newer label waits. */
export function useHeldActivity<Icon extends string>(
  activity: LiveActivity<Icon>,
): HeldActivity<Icon> {
  const [stored, setStored] = useState(() => startHeldActivity(activity, Date.now()));
  // The re-render at the deadline lets the waiting label through.
  const passed = useDeadlinePassed(stored.waitUntil);
  const now = passed ? Math.max(Date.now(), stored.waitUntil ?? 0) : Date.now();
  const held = advanceHeldActivity(stored, activity, now);
  if (held !== stored) setStored(held);
  return held;
}
