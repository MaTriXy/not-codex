import { RunId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { moveWaitingRun } from "./waitingRuns.ts";

describe("moveWaitingRun", () => {
  const runs = ["a", "b", "c", "d"].map((id) => ({ runId: RunId.make(id) }));
  it("preserves every other run and leaves the input intact for every move", () => {
    for (const run of runs) {
      for (const before of [...runs, null]) {
        if (run === before) continue;
        const move = { runId: run.runId, beforeRunId: before?.runId ?? null };
        const result = moveWaitingRun(runs, move)!;
        expect(result.filter((r) => r !== run)).toEqual(runs.filter((r) => r !== run));
        expect(result.length).toBe(runs.length);
        expect(result.indexOf(run)).toBe(before ? result.indexOf(before) - 1 : result.length - 1);
        expect(moveWaitingRun(result, move)).toBe(result);
      }
    }
    expect(runs.map((r) => r.runId)).toEqual(["a", "b", "c", "d"]);
  });
  it("rejects missing, self and cross-thread destinations", () => {
    const a = RunId.make("a");
    const other = RunId.make("foreign");
    expect(moveWaitingRun(runs, { runId: a, beforeRunId: a })).toBeNull();
    expect(moveWaitingRun(runs, { runId: a, beforeRunId: other })).toBeNull();
    expect(moveWaitingRun(runs, { runId: other, beforeRunId: null })).toBeNull();
  });
});
