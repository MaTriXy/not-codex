import { describe, expect, it } from "vite-plus/test";

import { safeRunText } from "./runText.ts";

describe("safeRunText", () => {
  it.each([
    ["Authorization: Bearer abc.def-123", "Authorization: Bearer [REDACTED]"],
    ["API_KEY=sk-123, next", "API_KEY=[REDACTED], next"],
    ['{"access_token": "a b\\"c", "name": "x"}', '{"access_token": "[REDACTED]", "name": "x"}'],
    ["the token budget is 10", "the token budget is 10"],
  ])("%s", (value, expected) => {
    expect(safeRunText(value, 200)).toBe(expected);
  });

  it("cuts long text", () => {
    expect(safeRunText("abcdef", 3)).toBe("abc");
  });
});
