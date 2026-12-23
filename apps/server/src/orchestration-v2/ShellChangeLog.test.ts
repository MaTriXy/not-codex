import { expect, it } from "vite-plus/test";
import { ProjectId, ThreadId } from "@notcodex/contracts";
import { makeShellChangeLog, type ShellChange } from "./ShellChangeLog.ts";

function change(sequence: number, id = "same"): ShellChange {
  return {
    sequence,
    aggregateKind: "thread",
    aggregateId: ThreadId.make(id),
    type: "thread.message-sent",
  };
}
it("retains only the newest routing fields across long bursts and colliding project and thread IDs", () => {
  const log = makeShellChangeLog();
  const project = {
    sequence: 5,
    aggregateKind: "project",
    aggregateId: ProjectId.make("same"),
    type: "project.deleted",
  } as const;
  log.record([
    project,
    ...Array.from({ length: 3000 }, (_, index) => ({
      ...change(index + 6),
      payload: { text: "sensitive" },
    })),
  ]);
  expect(log.changesAfter(4, 3005)).toEqual([project, change(3005)]);
  expect(log.changesAfter(100, 3005)).toEqual([change(3005)]);
  expect(log.changesAfter(3005, 3005)).toEqual([]);
  expect(log.changesAfter(3, 3005)).toBeUndefined();
  expect(log.changesAfter(4, 3004)).toBeUndefined();
});
it("invalidates cursors crossing an eviction, gap or reordered publish", () => {
  const log = makeShellChangeLog(2);
  expect(log.changesAfter(0, 1)).toBeUndefined();
  log.record([change(1, "a"), change(2, "b"), change(3, "a"), change(4, "c")]);
  expect(log.changesAfter(1, 4)).toBeUndefined();
  expect(log.changesAfter(2, 4)).toEqual([change(3, "a"), change(4, "c")]);
  log.record([change(6)]);
  expect(log.changesAfter(4, 6)).toBeUndefined();
  expect(log.changesAfter(5, 6)).toEqual([change(6)]);
  log.record([change(5), change(7)]);
  expect(log.changesAfter(5, 7)).toBeUndefined();
  expect(log.changesAfter(6, 7)).toEqual([change(7)]);
  log.record([change(7)]);
  expect(log.changesAfter(6, 7)).toBeUndefined();
});
