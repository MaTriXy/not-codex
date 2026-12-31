import { describe, expect, it } from "vite-plus/test";

import { currentLoopCheck, parseLoopInputs, type CheckedLoop } from "./loopy.ts";

describe("parseLoopInputs", () => {
  it("accepts only a JSON object", () => {
    expect(parseLoopInputs(" ")).toEqual({});
    expect(parseLoopInputs('{"branch":"main"}')).toEqual({ branch: "main" });
    for (const text of ["[]", "null", "1", "{"]) expect(parseLoopInputs(text)).toBeNull();
  });
});

describe("currentLoopCheck", () => {
  const checked: CheckedLoop = {
    environmentId: "one",
    yaml: "id: a",
    requestId: "request-1",
    result: {
      valid: true,
      ready: true,
      score: 90,
      name: "a",
      engineVersion: "0.8.0",
      diagnostics: [],
    },
  };

  it("drops a check when the text or the environment changed after it", () => {
    expect(currentLoopCheck(checked, { environmentId: "one", yaml: "id: a" })).toBe(checked);
    expect(currentLoopCheck(checked, { environmentId: "one", yaml: "id: b" })).toBeNull();
    expect(currentLoopCheck(checked, { environmentId: "two", yaml: "id: a" })).toBeNull();
    expect(currentLoopCheck(null, { environmentId: "one", yaml: "id: a" })).toBeNull();
  });
});
