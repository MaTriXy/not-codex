/** Shortest time a live tool label stays readable. */
export const MIN_TOOL_LABEL_MS = 1_000;
/** Thinking replaces a tool label only when it lasts at least this long. */
export const THINKING_DELAY_MS = 1_000;

export interface ActivityLabel<Icon extends string = string> {
  readonly key: string;
  readonly label: string;
  readonly iconName: Icon;
  readonly failed: boolean;
}

export type LiveActivity<Icon extends string = string> =
  | { readonly kind: "tool"; readonly label: ActivityLabel<Icon> }
  /** A real state, such as waiting. It shows at once and is never held. */
  | { readonly kind: "status"; readonly label: ActivityLabel<Icon> }
  | {
      readonly kind: "thinking";
      readonly label: ActivityLabel<Icon>;
      /** The tool that just failed. It shows at once, before Thinking. */
      readonly failedTool: ActivityLabel<Icon> | null;
    };

export interface HeldActivity<Icon extends string = string> {
  readonly shown: ActivityLabel<Icon>;
  /** Whether the shown label replaced another one, so it can fade in. */
  readonly replaced: boolean;
  /** When a newer tool may replace the shown label. Null when it is not held. */
  readonly heldUntil: number | null;
  /** When Thinking may replace the shown label. Null when nothing is thinking. */
  readonly thinkingAt: number | null;
  /** The next time the shown label must change. Null when it is up to date. */
  readonly waitUntil: number | null;
}

function show<Icon extends string>(
  label: ActivityLabel<Icon>,
  heldUntil: number | null,
  replaced: boolean,
): HeldActivity<Icon> {
  return { shown: label, replaced, heldUntil, thinkingAt: null, waitUntil: null };
}

export function startHeldActivity<Icon extends string>(
  activity: LiveActivity<Icon>,
  now: number,
): HeldActivity<Icon> {
  return show(activity.label, activity.kind === "tool" ? now + MIN_TOOL_LABEL_MS : null, false);
}

function sameLabel(a: ActivityLabel, b: ActivityLabel): boolean {
  return (
    a.key === b.key && a.label === b.label && a.iconName === b.iconName && a.failed === b.failed
  );
}

/**
 * Moves the shown label toward the current activity. Activities that come and
 * go during a hold are skipped, not queued, so the label never lags by more
 * than one hold. Returns the same state when nothing changes.
 */
export function advanceHeldActivity<Icon extends string>(
  state: HeldActivity<Icon>,
  activity: LiveActivity<Icon>,
  now: number,
): HeldActivity<Icon> {
  const { shown, heldUntil } = state;
  const next = activity.label;

  if (shown.key === next.key) {
    // The same activity, possibly with new text. Its hold does not restart.
    const upToDate = state.waitUntil === null && state.thinkingAt === null;
    if (upToDate && sameLabel(shown, next)) return state;
    return { ...state, shown: next, thinkingAt: null, waitUntil: null };
  }

  if (activity.kind === "status") return show(next, null, true);

  if (activity.kind === "tool") {
    if (next.failed || heldUntil === null || now >= heldUntil) {
      return show(next, now + MIN_TOOL_LABEL_MS, true);
    }
    if (state.waitUntil === heldUntil && state.thinkingAt === null) return state;
    return { ...state, thinkingAt: null, waitUntil: heldUntil };
  }

  // Only a tool label delays Thinking.
  if (heldUntil === null) return show(next, null, true);
  const { failedTool } = activity;
  if (failedTool && !(shown.key === failedTool.key && shown.failed)) {
    const until = now + MIN_TOOL_LABEL_MS;
    return {
      shown: failedTool,
      replaced: shown.key !== failedTool.key,
      heldUntil: until,
      thinkingAt: until,
      waitUntil: until,
    };
  }
  if (state.thinkingAt === null) {
    const thinkingAt = Math.max(heldUntil, now + THINKING_DELAY_MS);
    return { ...state, thinkingAt, waitUntil: thinkingAt };
  }
  return now >= state.thinkingAt ? show(next, null, true) : state;
}
