import { ThreadId, TurnId, type OrchestrationThreadShell } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { threadsThatWentIdle } from "./idleThreadPages.ts";
import { finished, running, stubThread } from "./threadShellFixture.test-helpers.ts";

function list(threads: OrchestrationThreadShell[], snapshotSequence: number) {
  return {
    threads,
    projects: [],
    snapshotSequence,
    eventLogId: "saved",
    updatedAt: stubThread.updatedAt,
  };
}
const now = "2026-05-01T00:00:00Z";
describe("threadsThatWentIdle", () => {
  it("finds finishes between lists without repeating them for unrelated changes", () => {
    const old = list([finished], 1);
    const again = {
      ...finished,
      latestTurn: { ...finished.latestTurn, turnId: TurnId.make("next") },
    };
    const added = { ...finished, id: ThreadId.make("new") };
    expect(
      threadsThatWentIdle(
        old,
        list([again, added, { ...stubThread, id: ThreadId.make("no-run") }], 2),
        now,
      ),
    ).toEqual([again, added]);
    expect(threadsThatWentIdle(old, list([{ ...finished, title: "Renamed" }], 2), now)).toEqual([]);
    expect(threadsThatWentIdle(list([running], 1), list([finished], 2), now)).toEqual([finished]);
  });
  it("saves a paused turn that finished without a visible running update", () => {
    const paused = {
      ...finished,
      latestTurn: { ...finished.latestTurn, completedAt: null },
      hasPendingUserInput: true,
    };
    expect(threadsThatWentIdle(list([paused], 1), list([finished], 2), now)).toEqual([finished]);
  });
  it("skips archived, settled, snoozed and active rows and ignores a new event log", () => {
    const before = list([running], 1);
    for (const row of [
      running,
      { ...finished, archivedAt: now },
      { ...finished, settledOverride: "settled" as const },
      { ...finished, snoozedAt: now, snoozedUntil: "2026-06-01T00:00:00Z" },
    ]) {
      expect(threadsThatWentIdle(before, list([row], 2), now)).toEqual([]);
    }
    expect(threadsThatWentIdle(before, { ...list([finished], 2), eventLogId: "new" }, now)).toEqual(
      [],
    );
    expect(threadsThatWentIdle(before, list([finished], 1), now)).toEqual([]);
  });
  it("limits a reconnect to the eight most recent completions", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      ...finished,
      id: ThreadId.make("thread-" + i),
      latestTurn: {
        ...finished.latestTurn,
        completedAt: `2026-04-01T00:00:${String(i).padStart(2, "0")}.000Z`,
      },
    }));
    expect(threadsThatWentIdle(list([stubThread], 1), list(rows, 2), now)).toEqual(
      rows.slice(-8).toReversed(),
    );
  });
});
