import { assert, it } from "@effect/vitest";

import { buildClaudeCapabilitiesProbeQueryOptions } from "./ClaudeProvider.ts";

it("isolates Claude capability probes from user MCP servers", () => {
  const abortController = new AbortController();
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController,
    environment: {
      HOME: "/home/user",
      ENABLE_CLAUDEAI_MCP_SERVERS: "true",
      FORCE_CODE_TERMINAL: "1",
    },
  });

  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.strictMcpConfig, true);
  assert.deepEqual(options.settingSources, ["user"]);
  assert.deepEqual(options.settings, { disableAllHooks: true });
  assert.deepEqual(options.allowedTools, []);
  assert.equal(options.persistSession, false);
  assert.equal(options.pathToClaudeCodeExecutable, "/usr/bin/claude");
  assert.equal(options.abortController, abortController);
  assert.equal(options.env?.FORCE_CODE_TERMINAL, undefined);
  assert.equal(options.env?.CLAUDE_CODE_AUTO_CONNECT_IDE, "0");
  assert.equal(options.env?.CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL, "1");
  assert.equal(options.env?.HOME, "/home/user");
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

it("limits launch settings in the probe and keeps project auth out of account checks", () => {
  const settings = {
    env: { PATH: "ignore", ANTHROPIC_API_KEY: "sample" },
    hooks: { SessionStart: [] },
    disableAllHooks: false,
    enabledPlugins: { "tools@shop": true },
  };
  const probe = (machineWide: boolean, enabledPlugins: unknown) =>
    buildClaudeCapabilitiesProbeQueryOptions({
      executablePath: "claude",
      abortController: new AbortController(),
      environment: {},
      launch: { machineWide, settings: { ...settings, enabledPlugins } },
    }).settings;
  assert.deepEqual(probe(false, settings.enabledPlugins), {
    disableAllHooks: true,
    enabledPlugins: settings.enabledPlugins,
  });
  assert.deepEqual(probe(true, settings.enabledPlugins), {
    disableAllHooks: true,
    enabledPlugins: settings.enabledPlugins,
    env: { ANTHROPIC_API_KEY: "sample" },
  });
  assert.deepEqual(probe(false, { "tools@shop": "invalid" }), { disableAllHooks: true });
});
