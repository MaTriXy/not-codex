import { resolveMcpSettings, applyServerSettingsPatch } from "@notcodex/shared/serverSettings";
import { DEFAULT_SERVER_SETTINGS, ProjectId, SkillName } from "@notcodex/contracts";
import { expect, it } from "@effect/vitest";
import { McpServers, ThreadId } from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import {
  resolveMcpServers,
  codexMcpConfig,
  claudeMcpServers,
  acpMcpServers,
} from "./ManagedMcpServers.ts";

const validSkill = Schema.is(SkillName);
const decode = Schema.decodeUnknownSync(McpServers);
const threadId = ThreadId.make("thread-1");
const command = { transport: { type: "stdio", command: "node", args: ["server.js"] } };
const remote = { transport: { type: "http", url: "https://example.org/mcp" } };
const servers = resolveMcpServers(
  decode({
    local: command,
    remote,
    switched: remote,
    other: command,
    off: { ...command, enabled: false },
  }),
  threadId,
  {},
);
it("keeps native transports and finds a free name for the Not Codex server", () => {
  const result = codexMcpConfig(
    { servers, endpoint: "http://localhost:9000/mcp" },
    {
      notcodex: { command: "existing" },
      notcodex_2: { url: "https://example.org" },
      local: { command: "old" },
      remote: { url: "old" },
      switched: { command: "native" },
      other: { url: "native" },
    },
  );
  expect(result.name).toBe("notcodex_3");
  expect(result.config).toEqual({
    "mcp_servers.notcodex_3": {
      url: "http://localhost:9000/mcp",
      bearer_token_env_var: "NOT_CODEX_MCP_BEARER_TOKEN",
    },
    "mcp_servers.local": {
      command: "node",
      args: ["server.js"],
      env: { NOT_CODEX_THREAD_ID: "thread-1", NOT_CODEX_MCP_SERVER: "1" },
    },
    "mcp_servers.remote": { url: "https://example.org/mcp", http_headers: {} },
  });
});
it("rejects invalid names and duplicate headers", () => {
  for (const name of ["notcodex", "name.other", "constructor", "bad name", "Local"])
    expect(() => decode({ [name]: command })).toThrow();
  expect(() =>
    decode({
      test: { transport: { ...remote.transport, headers: [{ name: "Foo" }, { name: "FOO" }] } },
    }),
  ).toThrow();
});
it("expands references once, skips missing credentials and keeps built-in tools", () => {
  const managed = resolveMcpServers(
    decode({
      local: {
        transport: {
          ...command.transport,
          args: ["${NAME:-server}.js"],
          env: [{ name: "TOKEN", value: "${env:API_KEY}" }],
        },
      },
      remote: {
        transport: {
          ...remote.transport,
          headers: [{ name: "Authorization", value: "Bearer ${MISSING}" }],
        },
      },
    }),
    threadId,
    { API_KEY: "${another}" },
  );
  const config = {
    servers: managed,
    endpoint: "http://localhost/mcp",
    authorizationHeader: "Bearer test",
  };
  expect(claudeMcpServers(config)).toEqual({
    notcodex: { type: "http", url: config.endpoint, headers: { Authorization: "Bearer test" } },
    local: {
      type: "stdio",
      command: "node",
      args: ["server.js"],
      env: { TOKEN: "${another}", NOT_CODEX_THREAD_ID: "thread-1", NOT_CODEX_MCP_SERVER: "1" },
    },
  });
  expect(acpMcpServers(config).map((s) => s.name)).toEqual(["notcodex", "local"]);
});

it("applies project switches and definitions, then only known thread switches", () => {
  const projectId = ProjectId.make("alpha");
  const other = ProjectId.make("beta");
  const initial = { ...DEFAULT_SERVER_SETTINGS, mcpServers: decode({ local: command, remote }) };
  const change = (
    name: string,
    server: import("@notcodex/contracts").McpServerProjectOverride | null,
  ) => ({ setProjectMcpServer: { projectId, name, server } });
  let settings = applyServerSettingsPatch(initial, change("local", { enabled: false }));
  settings = applyServerSettingsPatch(settings, change("private", initial.mcpServers.local!));
  settings = applyServerSettingsPatch(settings, change("remote", initial.mcpServers.local!));
  expect(resolveMcpSettings(settings, other)).toEqual(initial.mcpServers);
  const scoped = resolveMcpSettings(settings, projectId);
  expect(scoped.local?.enabled).toBe(false);
  expect(scoped.remote?.transport.type).toBe("stdio");
  expect(scoped.private?.enabled).toBe(true);
  expect(
    resolveMcpSettings(settings, projectId, {
      mcpServers: { local: true, private: false, unknown: true },
    }),
  ).toEqual({
    ...scoped,
    local: initial.mcpServers.local,
    private: { ...scoped.private, enabled: false },
  });
  settings = applyServerSettingsPatch(settings, change("remote", null));
  expect(resolveMcpSettings(settings, projectId).remote?.transport.type).toBe("http");
  expect(resolveMcpSettings(settings, other).private).toBeUndefined();
});

it("sends exact skill exclusions to Codex with its native server names intact", () => {
  const result = codexMcpConfig(
    { endpoint: "http://localhost/mcp", disabledSkills: ["app:review"] },
    { notcodex: {} },
  );
  expect(result.name).toBe("notcodex_2");
  expect(result.config.skills).toEqual({ config: [{ name: "app:review", enabled: false }] });
  for (const unsafe of ["*", "lint?", "__proto__"]) expect(validSkill(unsafe)).toBe(false);
});
