import { use, useState } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { advanceHeldLiveRow, startHeldLiveRow, type LiveRow } from "./heldLiveRow.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { LiveWorkEntryTimelineRow, ThinkingTimelineRow } from "./TimelineWorkGroupRows";

/**
 * The live tool row and the thinking row. Fast tools would replace each other before anyone can
 * read them, so each label stays for a second.
 */
export function HeldLiveRow({ row }: { row: LiveRow }) {
  const { routeThreadKey } = use(TimelineRowCtx);
  // Every thread uses the same row id, so a label must not carry over to the next thread.
  return <HeldRow key={routeThreadKey} row={row} />;
}

function HeldRow({ row }: { row: LiveRow }) {
  const [held, setHeld] = useState(() => startHeldLiveRow(row, Date.now()));
  const passed = useDeadlinePassed(held.waitUntil);
  if (held.current !== row || passed) {
    // The clock is read in the updater: the compiler would cache a reading made in render.
    setHeld((state) =>
      advanceHeldLiveRow(state, row, Math.max(Date.now(), passed ? (state.waitUntil ?? 0) : 0)),
    );
  }
  return held.shown.kind === "work-live" ? (
    <LiveWorkEntryTimelineRow row={held.shown} />
  ) : (
    <ThinkingTimelineRow row={held.shown} />
  );
}
