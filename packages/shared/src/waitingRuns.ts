import type { RunId } from "@notcodex/contracts";

/** Use stable run IDs across reconnects. A null destination means the end. */
export function moveWaitingRun<T extends { readonly runId: RunId }>(
  runs: readonly T[],
  move: { readonly runId: RunId; readonly beforeRunId: RunId | null },
): readonly T[] | null {
  const from = runs.findIndex((run) => run.runId === move.runId);
  if (from < 0 || move.runId === move.beforeRunId) return null;
  const to =
    move.beforeRunId === null
      ? runs.length
      : runs.findIndex((run) => run.runId === move.beforeRunId);
  if (to < 0) return null;
  if (from + 1 === to) return runs;
  const reordered = [...runs];
  reordered.splice(from, 1);
  reordered.splice(from < to ? to - 1 : to, 0, runs[from]!);
  return reordered;
}
