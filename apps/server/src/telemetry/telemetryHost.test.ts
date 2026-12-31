import { expect, it } from "vite-plus/test";

import { requireTelemetryHost } from "./telemetryHost.ts";

const full = { effectiveTier: "full", configuredTier: "full" } as const;

it("sends nothing without a receiver, whatever the user chose", () => {
  expect(requireTelemetryHost(full, " ")).toEqual({
    effectiveTier: "off",
    configuredTier: "full",
    lockedBy: "environment",
    lockDetail: "NOT_CODEX_TELEMETRY_HOST",
  });
  expect(requireTelemetryHost(full, "https://telemetry.example.com")).toBe(full);
});

it("keeps the reason of a stronger lock", () => {
  const policy = { ...full, effectiveTier: "off", lockedBy: "managed_policy" } as const;
  expect(requireTelemetryHost(policy, "")).toBe(policy);
});
