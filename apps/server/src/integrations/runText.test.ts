import { describe, expect, it } from "vite-plus/test";

import { safeRunText } from "./runText.ts";

describe("safeRunText", () => {
  it.each([
    ["Authorization: Bearer abc.def-123", "Authorization: Bearer [REDACTED]"],
    ["API_KEY=sk-123, next", "API_KEY=[REDACTED], next"],
    ['{"access_token": "a b\\"c", "name": "x"}', '{"access_token": "[REDACTED]", "name": "x"}'],
    ['password: "correct horse battery" next', "password:[REDACTED] next"],
    ["run --api-key=abc x-api-key: abc", "run --api-key=[REDACTED] x-api-key:[REDACTED]"],
    ["the token budget is 10", "the token budget is 10"],
  ])("%s", (value, expected) => {
    expect(safeRunText(value, 200)).toBe(expected);
  });

  it("reads a long word with hyphens at once", () => {
    // A search that starts again at each hyphen needs minutes for this.
    expect(safeRunText("a-".repeat(300_000), 4)).toBe("a-a-");
  });

  it("cuts long text", () => {
    expect(safeRunText("abcdef", 3)).toBe("abc");
  });
});
