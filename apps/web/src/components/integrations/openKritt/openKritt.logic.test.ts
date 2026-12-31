import { expect, it } from "vite-plus/test";

import { findingBlocks } from "./findingText.logic";
import { comparisonReason, readSecuritySearch, scanStatus } from "./openKritt.logic";

it("knows only paragraphs, lists and code in the text of a finding", () => {
  expect(
    findingBlocks(
      "First\nline\n\n- one\n- `two`\n1. three\n```js\nexec(x)\n\n- no list\n```\n[a](javascript:x) <img src=x>",
    ),
  ).toEqual([
    { kind: "paragraph", text: "First\nline" },
    { kind: "list", ordered: false, items: ["one", "`two`"] },
    { kind: "list", ordered: true, items: ["three"] },
    { kind: "code", text: "exec(x)\n\n- no list" },
    { kind: "paragraph", text: "[a](javascript:x) <img src=x>" },
  ]);
  expect(findingBlocks("```\nnever closed")).toEqual([{ kind: "code", text: "never closed" }]);
});

it("shows how a scan ended, also when Open Kritt never confirmed it", () => {
  const label = (scan: Parameters<typeof scanStatus>[0]) => scanStatus(scan).badge;
  expect(label({ state: "cancelled", status: null, resolution: "unknown" })).toBe("outline");
  expect(label({ state: "failed", status: "running", resolution: "accepted" })).toBe("error");
  expect(label({ state: "waiting", status: null, resolution: "policy-required" })).toBe("warning");
  expect(label({ state: "succeeded", status: "completed", resolution: "accepted" })).toBe(
    "success",
  );
});

it("explains every result that proves nothing", () => {
  expect(
    comparisonReason({ conclusion: "not-reproduced", reason: "nothing-found" }),
  ).not.toBeNull();
  expect(comparisonReason({ conclusion: "still-present", reason: null })).toBeNull();
});

it("reads ids from the address, also when they look like numbers", () => {
  expect(readSecuritySearch({ finding: 42, scan: " ", project: ["x"], new: true })).toEqual({
    env: undefined,
    project: undefined,
    scan: undefined,
    finding: "42",
    new: true,
  });
});
