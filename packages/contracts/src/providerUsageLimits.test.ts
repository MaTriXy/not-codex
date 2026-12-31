import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ProviderUsageLimitsSnapshot } from "./providerUsageLimits.ts";

const decodeSnapshot = Schema.decodeUnknownSync(ProviderUsageLimitsSnapshot);

describe("ProviderUsageLimitsSnapshot", () => {
  it("drops windows of a kind that only a newer server knows", () => {
    const window = {
      id: "session",
      kind: "session",
      label: "5-hour limit",
      usedPercent: 42,
      observedAt: "2027-01-01T06:00:00.000Z",
    };
    const decoded = decodeSnapshot({
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          windows: [window, { ...window, id: "daily", kind: "daily" }],
        },
      ],
    });
    expect(decoded.providers[0]?.windows).toEqual([window]);
  });
});
