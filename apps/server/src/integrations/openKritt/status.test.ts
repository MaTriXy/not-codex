import { expect, it } from "vite-plus/test";

import { pollDelayMs, runStateOf } from "./status.ts";

it.each([
  ["pending", "queued"],
  ["prewarming_cache", "queued"],
  ["queued", "queued"],
  ["running", "running"],
  ["post_processing", "running"],
  ["paused", "waiting"],
  ["rate_limited", "waiting"],
  ["completed", "succeeded"],
  ["stopped", "cancelled"],
  ["failed", "failed"],
] as const)("maps the scan status %s to the run state %s", (status, state) => {
  expect(runStateOf(status)).toBe(state);
});

it("looks less often after failures, and at least every five minutes", () => {
  expect([0, 1, 2, 3].map((failures) => pollDelayMs(failures, 5_000))).toEqual([
    5_000, 10_000, 20_000, 40_000,
  ]);
  expect(pollDelayMs(1_000, 5_000)).toBe(300_000);
});
