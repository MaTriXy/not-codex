import { describe, expect, it } from "vite-plus/test";
import { suggestMcpServerName, hasAgentMcpServer } from "./agentMcpImports";
describe("MCP imports", () => {
  const transport = { type: "stdio", command: "node", args: ["one two"], env: [] } as const;
  const candidate = { name: "NotCodex", transport, sources: [], dropped: [], valuesToEnter: [] };
  it("recognizes reserved and truncated suggestions even when switched off", () => {
    for (const name of ["NotCodex", "constructor", "prototype", "a".repeat(57)]) {
      const key = suggestMcpServerName(name, new Set([name.slice(0, 48)]));
      expect(key.endsWith("-2")).toBe(true);
      expect(key.length).toBeLessThanOrEqual(48);
      expect(
        hasAgentMcpServer({ ...candidate, name }, { [key]: { transport, enabled: false } }),
      ).toBe(true);
    }
  });
  it("distinguishes different arguments and environment references", () => {
    const found = (args: string[], value: string) => ({
      ...candidate,
      transport: { ...transport, args, env: [{ name: "A", sensitive: false, value }] },
    });
    const configs = {
      "notcodex-2": { enabled: true, transport: found(["one two"], "${X}").transport },
    };
    expect(hasAgentMcpServer(found(["one", "two"], "${X}"), configs)).toBe(false);
    expect(hasAgentMcpServer(found(["one two"], "${Y}"), configs)).toBe(false);
    expect(hasAgentMcpServer(found(["one two"], "${X}"), configs)).toBe(true);
  });
});
