import { describe, expect, it } from "vite-plus/test";

import { usablePairingScopes } from "./usablePairingScopes";

describe("usablePairingScopes", () => {
  const scopes = ["orchestration:read", "relay:read", "relay:write", "relay:configure"] as const;

  it("leaves out relay permissions without Not Codex Connect", () => {
    expect(usablePairingScopes(scopes, false)).toEqual(["orchestration:read"]);
  });

  it("offers every permission with Not Codex Connect", () => {
    expect(usablePairingScopes(scopes, true)).toEqual(scopes);
  });
});
