import * as NodeOS from "node:os";
import {
  type AgentMcpServer,
  type AgentMcpServerSource,
  type AgentMcpServers,
  McpServerTransport,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  ClaudeSettings,
  CodexSettings,
  resolveProviderInstanceEnabled,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseJsonc, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

import { expandHomePath } from "../pathExpansion.ts";
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";

/** One server as one config file states it. */
export interface FoundMcpServer {
  readonly name: string;
  readonly transport?: McpServerTransport;
  readonly unsupported?: NonNullable<AgentMcpServer["unsupported"]>;
  readonly valuesToEnter: ReadonlyArray<string>;
  readonly dropped: ReadonlyArray<string>;
  readonly disabled: boolean;
  /** The folder of the one project the server applies to. */
  readonly project?: string;
}

const serverKey = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      transport: Schema.optionalKey(McpServerTransport),
      unsupported: Schema.optionalKey(Schema.String),
    }),
  ),
);
const decodeTransport = Schema.decodeUnknownOption(McpServerTransport);
// Only a plain reference, alone or after an auth scheme: a fallback (`${TOKEN:-sk-…}`) or other
// text beside it can hold the secret itself.
const variableName = (value: string | undefined) =>
  value && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ? value : undefined;
const REFERENCE = /^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOf = (value: unknown) => (typeof value === "string" ? value : undefined);

const headerKey = (name: string) => name.toLowerCase();

/**
 * Written values stay behind for the user to enter again; a plain reference or "" comes along.
 * A blank name would fail the whole server's decode, so it is skipped, and only the first entry
 * per `key` is kept so a discarded duplicate never asks for a value.
 */
function variables(
  record: unknown,
  valuesToEnter: Array<string>,
  label = (name: string) => name,
  key = (name: string) => name,
) {
  if (!isRecord(record)) return [];
  const seen = new Set<string>();
  return Object.entries(record).flatMap(([rawName, value]) => {
    const name = rawName.trim();
    if (name === "" || typeof value !== "string" || seen.has(key(name))) return [];
    seen.add(key(name));
    if (value === "" || REFERENCE.test(value)) return [{ name, value, sensitive: false }];
    valuesToEnter.push(label(name));
    return [{ name, value: "", sensitive: true }];
  });
}

function found(
  name: string,
  transport: unknown,
  rest: Omit<FoundMcpServer, "name" | "transport">,
): FoundMcpServer | undefined {
  if (rest.unsupported !== undefined) return { name, ...rest };
  const decoded = decodeTransport(transport);
  if (Option.isSome(decoded)) {
    const t = decoded.value;
    // Plaintext command fields and URLs travel to the client. Skip likely credentials.
    if (t.type === "http") {
      const url = URL.parse(t.url);
      if (!url || url.username || url.password || url.search || url.hash)
        return { name, ...rest, unsupported: "manual" };
    } else if (
      [t.command, ...t.args].some((part) =>
        /[\r\n]|(?:^|\s)(?:--?(?:api[-_]?key|token|password|secret|header|authorization|bearer|access[-_]?token)|-H)(?:\s|=|$)|https?:\/\/[^\s]+[@?#]|\x24\{[^}]+:-[^}]+\}/i.test(
          part,
        ),
      )
    )
      return { name, ...rest, unsupported: "manual" };
  }
  return Option.isSome(decoded) ? { name, transport: decoded.value, ...rest } : undefined;
}

// The `mcpServers` shape Claude, Cursor, Kiro, Antigravity and fx share.
const JSON_ENTRY_KEYS = new Set([
  "type",
  "command",
  "args",
  "env",
  "url",
  "serverUrl",
  "httpUrl",
  "headers",
  "disabled",
  "enabled",
]);

function jsonEntry(name: string, entry: unknown, project?: string): FoundMcpServer | undefined {
  if (!isRecord(entry)) return undefined;
  const valuesToEnter: Array<string> = [];
  const dropped = Object.keys(entry).filter((key) => !JSON_ENTRY_KEYS.has(key));
  // As in a pasted settings.json entry: `enabled` wins over `disabled` when both are set.
  const disabled = "enabled" in entry ? entry.enabled === false : entry.disabled === true;
  const common = {
    valuesToEnter,
    dropped,
    disabled,
    ...(project === undefined ? {} : { project }),
  };
  const command = stringOf(entry.command);
  if (command !== undefined) {
    const args = Array.isArray(entry.args)
      ? entry.args.filter((arg) => typeof arg === "string")
      : [];
    return found(
      name,
      { type: "stdio", command, args, env: variables(entry.env, valuesToEnter) },
      common,
    );
  }
  const url = stringOf(entry.url) ?? stringOf(entry.serverUrl) ?? stringOf(entry.httpUrl);
  if (url === undefined) return undefined;
  if (entry.type === "sse") return found(name, undefined, { ...common, unsupported: "sse" });
  // Claude's WebSocket servers aren't HTTP ones, and Not Codex has no transport for them.
  if (entry.type === "ws") return undefined;
  const headers = variables(
    entry.headers,
    valuesToEnter,
    (header) => `${header} header`,
    headerKey,
  );
  return found(name, { type: "http", url, headers }, common);
}

function jsonServers(servers: unknown, project?: string): ReadonlyArray<FoundMcpServer> {
  if (!isRecord(servers)) return [];
  return Object.entries(servers).flatMap(([name, entry]) => jsonEntry(name, entry, project) ?? []);
}

function readConfig(text: string): unknown {
  const errors: ParseError[] = [];
  const file: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  return errors.length ? undefined : file;
}

/** A JSON (or JSONC) file with a top-level `mcpServers`. */
function parseMcpServersJson(text: string): ReadonlyArray<FoundMcpServer> {
  const file = readConfig(text);
  return isRecord(file) ? jsonServers(file.mcpServers) : [];
}

/** Claude's `.claude.json`: user servers, then each project's own. */
export function parseClaudeJson(text: string): ReadonlyArray<FoundMcpServer> {
  const file = readConfig(text);
  if (!isRecord(file)) return [];
  const projects = isRecord(file.projects) ? Object.entries(file.projects) : [];
  return [
    ...jsonServers(file.mcpServers),
    ...projects.flatMap(([folder, project]) =>
      isRecord(project) ? jsonServers(project.mcpServers, folder) : [],
    ),
  ];
}

const CODEX_ENTRY_KEYS = new Set([
  "command",
  "args",
  "env",
  "env_vars",
  "url",
  "bearer_token_env_var",
  "http_headers",
  "env_http_headers",
  "enabled",
]);

/** One entry per name, the first winning: a value written out beats one passed through. */
function firstByName<A extends { readonly name: string }>(
  entries: ReadonlyArray<A>,
  key: (name: string) => string = (name) => name,
): ReadonlyArray<A> {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    const name = key(entry.name);
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

/** Codex's `config.toml` `[mcp_servers.<name>]` tables. */
export function parseCodexToml(text: string): ReadonlyArray<FoundMcpServer> {
  const file: unknown = parseToml(text);
  if (!isRecord(file) || !isRecord(file.mcp_servers)) return [];
  return Object.entries(file.mcp_servers).flatMap(([name, entry]) => {
    if (!isRecord(entry)) return [];
    const valuesToEnter: Array<string> = [];
    const common = {
      valuesToEnter,
      dropped: Object.keys(entry).filter((key) => !CODEX_ENTRY_KEYS.has(key)),
      disabled: entry.enabled === false,
    };
    // Names Codex passes through from its own environment, skipping unset ones: an empty default
    // keeps Not Codex from leaving the whole server out over one.
    const passedThrough = (Array.isArray(entry.env_vars) ? entry.env_vars : []).flatMap((item) => {
      // Codex also takes `{ name, source }`; Not Codex starts the server on its own host either way.
      const variable = (
        typeof item === "string" ? item : isRecord(item) ? stringOf(item.name) : undefined
      )?.trim();
      return variable && variableName(variable)
        ? [{ name: variable, value: `\${${variable}:-}` }]
        : [];
    });
    const command = stringOf(entry.command);
    if (command !== undefined) {
      const args = Array.isArray(entry.args)
        ? entry.args.filter((arg) => typeof arg === "string")
        : [];
      const env = firstByName([...variables(entry.env, valuesToEnter), ...passedThrough]);
      return found(name, { type: "stdio", command, args, env }, common) ?? [];
    }
    const url = stringOf(entry.url);
    if (url === undefined) return [];
    const bearer = variableName(stringOf(entry.bearer_token_env_var)?.trim());
    const headers = firstByName(
      [
        ...variables(entry.http_headers, valuesToEnter, (header) => `${header} header`, headerKey),
        ...(bearer ? [{ name: "Authorization", value: `Bearer \${${bearer}}` }] : []),
        ...(isRecord(entry.env_http_headers)
          ? Object.entries(entry.env_http_headers).flatMap(([header, variable]) => {
              const name = header.trim();
              const reference = variableName(stringOf(variable)?.trim());
              return name && reference ? [{ name, value: `\${${reference}:-}` }] : [];
            })
          : []),
      ],
      headerKey,
    );
    return found(name, { type: "http", url, headers }, common) ?? [];
  });
}

interface ConfigFile {
  readonly agent: string;
  readonly path: string;
  readonly parse: (text: string) => ReadonlyArray<FoundMcpServer>;
}

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);

const enabledInstances = (
  providerInstances: ProviderInstanceConfigMap,
  driver: "claudeAgent" | "codex",
) =>
  Object.values(providerInstances).filter(
    (instance) => instance.driver === driver && resolveProviderInstanceEnabled(instance),
  );

const configFiles = Effect.fn("AgentMcpServers.configFiles")(function* (
  providerInstances: ProviderInstanceConfigMap,
) {
  const path = yield* Path.Path;
  const home = NodeOS.homedir();
  const env = process.env;
  const dir = (variable: string, fallback: string) => {
    const value = env[variable]?.trim();
    return value === undefined || value.length === 0 ? path.join(home, fallback) : value;
  };
  // An instance's own environment can move its home, as it does when Not Codex starts the agent.
  const variable = (instance: ProviderInstanceConfig, name: string) => {
    const entry = instance.environment?.findLast((item) => item.name === name);
    if (entry?.sensitive) return undefined;
    return expandHomePath((entry?.value ?? env[name] ?? "").trim());
  };
  const claudeFiles: Array<string> = [];
  for (const instance of enabledInstances(providerInstances, "claudeAgent")) {
    const config = decodeClaudeSettings(instance.config ?? {});
    if (Option.isNone(config)) continue;
    const configDir = variable(instance, "CLAUDE_CONFIG_DIR");
    // Our launcher migrates the legacy root file to .claude on first launch.
    const root = config.value.homePath.trim();
    if (!root && configDir === undefined) continue;
    const folder = root ? path.join(expandHomePath(root), ".claude") : configDir || home;
    claudeFiles.push(path.join(folder, ".claude.json"));
  }
  const codexFiles: Array<string> = [];
  for (const instance of enabledInstances(providerInstances, "codex")) {
    const config = decodeCodexSettings(instance.config ?? {});
    if (Option.isNone(config)) continue;
    const codexHome = variable(instance, "CODEX_HOME");
    if (!config.value.homePath.trim() && codexHome === undefined) continue;
    const settings =
      config.value.homePath.trim().length === 0 && codexHome
        ? { ...config.value, homePath: codexHome }
        : config.value;
    // A shadow home links the shared home's config.toml.
    const layout = yield* resolveCodexHomeLayout(settings);
    codexFiles.push(path.join(layout.sharedHomePath, "config.toml"));
  }
  const unique = (files: Array<string>) => [...new Set(files)];
  return [
    ...unique(claudeFiles).map((file) => ({
      agent: "Claude",
      path: file,
      parse: parseClaudeJson,
    })),
    ...unique(codexFiles).map((file) => ({
      agent: "Codex",
      path: file,
      parse: parseCodexToml,
    })),
    {
      agent: "Cursor",
      // CURSOR_CONFIG_DIR moves only Cursor's cli-config.json; it loads MCP servers from here.
      path: path.join(home, ".cursor", "mcp.json"),
      parse: parseMcpServersJson,
    },
    {
      agent: "Kiro",
      path: path.join(home, ".kiro", "settings", "mcp.json"),
      parse: parseMcpServersJson,
    },
    {
      agent: "Antigravity",
      path: path.join(home, ".gemini", "antigravity", "mcp_config.json"),
      parse: parseMcpServersJson,
    },
    {
      agent: "fx",
      path: path.join(dir("FX_HOME", ".fx"), "mcp.json"),
      parse: parseMcpServersJson,
    },
  ] satisfies ReadonlyArray<ConfigFile>;
});

/** Read only known config files. No client-supplied paths or provider writes. */
export const listAgentMcpServers = Effect.fn("listAgentMcpServers")(function* (
  fs: FileSystem.FileSystem,
  providerInstances: ProviderInstanceConfigMap,
): Effect.fn.Return<AgentMcpServers, never, Path.Path> {
  const home = NodeOS.homedir();
  const path = yield* Path.Path;
  const tilde = (file: string) =>
    file === home || file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
  const merged = new Map<
    string,
    {
      server: AgentMcpServer;
      sources: Array<AgentMcpServerSource>;
      dropped: Array<string>;
    }
  >();
  for (const config of yield* configFiles(providerInstances)) {
    const info = yield* fs.stat(config.path).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File" || info.value.size > 16 * 1024 * 1024)
      continue;
    const text = yield* fs.readFileString(config.path).pipe(Effect.option);
    if (Option.isNone(text)) continue;
    // A file the agent itself couldn't read either names nothing worth offering.
    const servers = yield* Effect.try({
      try: () => config.parse(text.value),
      catch: () => "unreadable" as const,
    }).pipe(Effect.orElseSucceed(() => []));
    for (const { project, disabled, ...server } of servers) {
      const source: AgentMcpServerSource = {
        agent: config.agent,
        file: tilde(config.path),
        ...(project === undefined ? {} : { project: tilde(project) }),
        ...(disabled ? { disabled } : {}),
      };
      const key = serverKey(server);
      const existing = merged.get(key);
      if (existing === undefined) {
        const sources = [source];
        const dropped = [...server.dropped];
        merged.set(key, { server: { ...server, sources, dropped }, sources, dropped });
      } else {
        existing.sources.push(source);
        // Every file's settings Not Codex leaves out are named, not just the first's.
        for (const setting of server.dropped) {
          if (!existing.dropped.includes(setting)) existing.dropped.push(setting);
        }
      }
    }
  }
  const servers = [...merged.values()].map(({ server }) => server);
  return { servers };
});
