import { describe, expect, it } from "vite-plus/test";

import { readIntegrationRunsSearch } from "./runs.logic";

describe("readIntegrationRunsSearch", () => {
  it("reads the environment and the run of a shared link", () => {
    expect(readIntegrationRunsSearch({ env: "laptop", run: "loopy-1", other: "x" })).toEqual({
      env: "laptop",
      run: "loopy-1",
    });
  });

  it("drops empty, long and non-text values", () => {
    expect(readIntegrationRunsSearch({ env: " ", run: "x".repeat(201) })).toEqual({
      env: undefined,
      run: undefined,
    });
    expect(readIntegrationRunsSearch({ env: 4, run: ["a"] })).toEqual({
      env: undefined,
      run: undefined,
    });
  });
});
