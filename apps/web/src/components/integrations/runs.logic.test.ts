import { describe, expect, it } from "vite-plus/test";

import { searchSettings } from "../settings/settingsSearch";
import { INTEGRATION_NAMES } from "./integrationUi";
import { readIntegrationRunsSearch } from "./runs.logic";

it("finds every integration by its name in the settings search", () => {
  for (const name of Object.values(INTEGRATION_NAMES)) {
    expect(searchSettings(name)[0]?.to, name).toBe("/settings/agent-integrations");
  }
});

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
