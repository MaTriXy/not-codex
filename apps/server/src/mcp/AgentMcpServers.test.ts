import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@notcodex/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { listAgentMcpServers, parseClaudeJson, parseCodexToml } from "./AgentMcpServers.ts";
const encodeJson = Schema.encodeSync(Schema.UnknownFromJsonString);

it("brings references along and leaves written secrets for the user", () => {
  const [server] = parseClaudeJson(
    encodeJson({
      mcpServers: {
        tracker: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: {
            Authorization: "Bearer sk-live-123",
            "X-Team": "${TEAM_ID}",
            "X-Key": "${KEY:-sk-live-456}",
            "X-Debug": "",
          },
        },
      },
    }),
  );
  assert.deepStrictEqual(server?.transport, {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: "", sensitive: true },
      { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
      { name: "X-Key", value: "", sensitive: true },
      { name: "X-Debug", value: "", sensitive: false },
    ],
  });
  assert.deepStrictEqual(server?.valuesToEnter, ["Authorization header", "X-Key header"]);
});

it("reads Codex's passed-through variables and bearer token as references", () => {
  const servers = parseCodexToml(`
[mcp_servers.notes]
command = "notes-mcp"
args = ["--stdio"]
env_vars = ["NOTES_HOME", "NOTES_TEAM", { name = "NOTES_LOG", source = "local" }]
cwd = "/srv"

[mcp_servers.notes.env]
NOTES_TEAM = "\${TEAM}"

[mcp_servers.tracker]
url = "https://tracker.example/mcp"
bearer_token_env_var = "TRACKER_TOKEN"
enabled = false
`);
  assert.deepStrictEqual(
    servers.map(({ name, transport, dropped, disabled }) => ({
      name,
      transport,
      dropped,
      disabled,
    })),
    [
      {
        name: "notes",
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: ["--stdio"],
          // The value written out wins over the one passed through; an unset one is skipped.
          env: [
            { name: "NOTES_TEAM", value: "${TEAM}", sensitive: false },
            { name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false },
            { name: "NOTES_LOG", value: "${NOTES_LOG:-}", sensitive: false },
          ],
        },
        dropped: ["cwd"],
        disabled: false,
      },
      {
        name: "tracker",
        transport: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "Bearer ${TRACKER_TOKEN}", sensitive: false }],
        },
        dropped: [],
        disabled: true,
      },
    ],
  );
});

it("keeps a Codex server with blank names, asking only for the header it keeps", () => {
  const servers = parseCodexToml(`
[mcp_servers.notes]
command = "notes-mcp"
env_vars = ["   ", " NOTES_HOME "]

[mcp_servers.api]
url = "https://api.example/mcp"

[mcp_servers.api.http_headers]
"   " = "sk-blank"
" X-Api-Key " = "sk-one"
"x-api-key" = "sk-two"

[mcp_servers.api.env_http_headers]
"" = "TENANT_ID"
`);
  assert.deepStrictEqual(
    servers.map(({ name, transport, valuesToEnter }) => ({ name, transport, valuesToEnter })),
    [
      {
        name: "notes",
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: [],
          env: [{ name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false }],
        },
        valuesToEnter: [],
      },
      {
        name: "api",
        transport: {
          type: "http",
          url: "https://api.example/mcp",
          headers: [{ name: "X-Api-Key", value: "", sensitive: true }],
        },
        valuesToEnter: ["X-Api-Key header"],
      },
    ],
  );
});

it("keeps projects distinct, skips WebSockets and flags older transports", () => {
  const servers = parseClaudeJson(
    '{"mcpServers":{"a":{"url":"https://a","type":"ws"},"b":{"url":"https://b","type":"sse"}},"projects":{"/p":{"mcpServers":{"a":{"command":"node","disabled":true,"timeout":1}}}}}',
  );
  assert.deepStrictEqual(
    servers.map((s) => [s.name, s.project, s.disabled, s.unsupported, s.dropped]),
    [
      ["b", undefined, false, "sse", []],
      ["a", "/p", true, undefined, ["timeout"]],
    ],
  );
});
it("withholds common inline credentials and malformed references", () => {
  const servers = parseCodexToml(
    "" +
      '[mcp_servers.secret]\ncommand = "node"\nargs = ["--api-key", "private"]\n' +
      '[mcp_servers.url]\nurl = "https://test.example/mcp?key=private"\n' +
      '[mcp_servers.auth]\nurl = "https://test.example/mcp"\nbearer_token_env_var = "TOKEN:-private"\n',
  );
  assert.deepStrictEqual(
    servers.map((s) => s.unsupported),
    ["manual", "manual", undefined],
  );
  assert.deepStrictEqual(
    servers.map((s) => s.transport),
    [undefined, undefined, { type: "http", url: "https://test.example/mcp", headers: [] }],
  );
});

it("ignores incomplete JSON files", () => {
  assert.deepStrictEqual(parseClaudeJson('{"mcpServers":{"test":{"command":"node"}}'), []);
});

it.layer(NodeServices.layer)("Agent files", (it) => {
  it.effect(
    "uses configured homes and merges equivalent commands without scanning disabled providers",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const files = new Map([
          [path.join(root, "config.toml"), '[mcp_servers.cli]\ncommand="echo"\nenabled=false\n'],
          [
            path.join(NodeOS.homedir(), "fixture", ".claude.json"),
            '{"mcpServers":{"cli":{"command":"echo","timeout":1}}}',
          ],
          [
            path.join(NodeOS.homedir(), ".cursor", "mcp.json"),
            '// test\n{"mcpServers":{"cli":{"command":"echo","args":["x"]}}}',
          ],
        ]);
        const stub = path.join(root, "stub");
        yield* fs.writeFileString(stub, "test");
        const checked: string[] = [];
        const isolated = FileSystem.makeNoop({
          stat: (file) => {
            checked.push(file);
            return fs.stat(files.has(file) ? stub : path.join(root, "absent"));
          },
          readFileString: (file) => Effect.succeed(files.get(file) ?? ""),
        });
        const { servers } = yield* listAgentMcpServers(isolated, {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            config: { shadowHomePath: path.join(root, "shadow") },
            environment: [{ name: "CODEX_HOME", value: root, sensitive: false }],
          },
          [ProviderInstanceId.make("other")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: { homePath: path.join(root, "ignore") },
          },
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            environment: [{ name: "CLAUDE_CONFIG_DIR", value: "~/fixture", sensitive: false }],
          },
        });
        assert.isFalse(checked.includes(path.join(root, "ignore", "config.toml")));
        assert.deepStrictEqual(
          servers.map((s) => s.sources.map((source) => [source.agent, !!source.disabled])),
          [
            [
              ["Claude", false],
              ["Codex", true],
            ],
            [["Cursor", false]],
          ],
        );
        assert.deepStrictEqual(servers[0]?.dropped, ["timeout"]);
      }),
  );
});
