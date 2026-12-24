import { it, expect } from "vite-plus/test";
import { makeNoPullRequestRechecks } from "./noPullRequestRechecks.ts";

it("rotates idle branches without delaying known PRs or freshly pushed branches", () => {
  const queue = makeNoPullRequestRechecks();
  const now = Date.parse("2026-04-11T00:00:00Z");
  const branches = Array.from({ length: 7 }, (_, index) => ({
    key: "topic-" + index,
    activityAtMs: now - index,
  }));
  expect([...queue.select(now, branches)]).toEqual(["topic-0", "topic-1", "topic-2", "topic-3"]);
  queue.record("topic-0", now, true);
  expect([...queue.select(now + 60000, branches)]).toEqual([
    "topic-0",
    "topic-4",
    "topic-5",
    "topic-6",
  ]);
  expect([...queue.select(now + 120000, branches)]).toEqual(["topic-0"]);
  expect(queue.select(now + 1800000, branches).has("topic-1")).toBe(true);
  queue.retain(new Set(["topic-0"]));
  expect(queue.select(now + 1800001, branches).has("topic-1")).toBe(true);
});
