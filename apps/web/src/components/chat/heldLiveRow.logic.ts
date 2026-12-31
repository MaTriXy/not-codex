import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import type { TimelineRow } from "./timelineRowContext";

/** Shortest time a live tool label stays readable. */
export const MIN_TOOL_LABEL_MS = 1_000;

export type LiveRow = Extract<TimelineRow, { kind: "work-live" | "thinking" }>;

export interface HeldLiveRow {
  /** The row the timeline has now. */
  readonly current: LiveRow;
  readonly shown: LiveRow;
  /** When a newer tool may replace the shown one. Null when it is not held. */
  readonly heldUntil: number | null;
  /** When the shown row must change next. Null when it is up to date. */
  readonly waitUntil: number | null;
}

function rowKey(row: LiveRow): string {
  return row.kind === "work-live"
    ? `tool:${row.entry.toolCallId ?? row.entry.id}`
    : `thinking:${row.label ?? ""}`;
}

/** A state the user must see at once: a failure, an approval, or a tool that no longer runs. */
function isUrgent(row: LiveRow): boolean {
  if (row.kind === "thinking") return row.label !== undefined;
  return (
    !row.active ||
    row.entry.projectedItem?.item.type === "approval_request" ||
    workEntryDisplayIndicatesToolFailure(row.entry)
  );
}

function show(row: LiveRow, now: number): HeldLiveRow {
  const holds = row.kind === "work-live" && !isUrgent(row) && row.entry.itemType !== "reasoning";
  return {
    current: row,
    shown: row,
    heldUntil: holds ? now + MIN_TOOL_LABEL_MS : null,
    waitUntil: null,
  };
}

export const startHeldLiveRow = show;

/**
 * Moves the shown row toward the current one. Tools that come and go during a hold are skipped,
 * not queued, so the label never lags by more than one hold.
 */
export function advanceHeldLiveRow(state: HeldLiveRow, row: LiveRow, now: number): HeldLiveRow {
  if (rowKey(state.shown) === rowKey(row)) {
    // The same tool, possibly with new text. Its hold does not restart.
    return { current: row, shown: row, heldUntil: state.heldUntil, waitUntil: null };
  }
  if (isUrgent(row) || state.heldUntil === null || now >= state.heldUntil) return show(row, now);
  // The group around the label stays current, so opening it while a label is held still works.
  const shown =
    row.kind === "work-live" && state.shown.kind === "work-live"
      ? { ...row, entry: state.shown.entry }
      : state.shown;
  return { current: row, shown, heldUntil: state.heldUntil, waitUntil: state.heldUntil };
}
