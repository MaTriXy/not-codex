import { expect, it } from "vite-plus/test";

import { resolveStoreIdentity } from "./storeIdentity.ts";

const ours = {
  NOT_CODEX_EAS_PROJECT_ID: "11111111-1111-4111-8111-111111111111",
  NOT_CODEX_EAS_OWNER: "example",
  NOT_CODEX_APPLE_TEAM_ID: "ABCDE12345",
};

it("stops a build on Expo's servers and names what is missing", () => {
  expect(() =>
    resolveStoreIdentity({ ...ours, NOT_CODEX_EAS_OWNER: " ", EAS_BUILD: "true" }),
  ).toThrow("Set NOT_CODEX_EAS_OWNER before you build with EAS");
  expect(resolveStoreIdentity({ ...ours, EAS_BUILD: "true" })).toEqual({
    configured: true,
    easProjectId: ours.NOT_CODEX_EAS_PROJECT_ID,
    easOwner: "example",
    appleTeamId: "ABCDE12345",
  });
});

it("lets a local build run without accounts", () => {
  expect(resolveStoreIdentity({}).configured).toBe(false);
});
