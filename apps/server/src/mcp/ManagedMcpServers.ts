import type { McpServers, ThreadId } from "@notcodex/contracts";

type ResolvedServer = { readonly name: string } & (
  | {
      readonly type: "http";
      readonly gateway?: true;
      readonly url: string;
      readonly headers: Record<string, string>;
    }
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly onDemand?: boolean;
      readonly args: string[];
      readonly env: Record<string, string>;
    }
);
export type ManagedMcpServers = ReadonlyArray<ResolvedServer>;
type Session = {
  readonly servers?: ManagedMcpServers;
  readonly disabledSkills?: readonly string[];
  readonly endpoint: string;
  readonly authorizationHeader: string;
};

export function resolveMcpServers(
  servers: McpServers,
  threadId: ThreadId,
  environment: NodeJS.ProcessEnv,
): ManagedMcpServers {
  const result: ResolvedServer[] = [];
  for (const [name, { enabled, transport }] of Object.entries(servers)) {
    if (!enabled) continue;
    let missing = false;
    const expand = (text: string) =>
      text.replace(
        /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
        (_, key: string, fallback: string | undefined) => {
          const value = environment[key];
          if (fallback !== undefined && !value) return fallback;
          if (value === undefined) missing = true;
          return value ?? "";
        },
      );
    const entries = transport.type === "http" ? transport.headers : transport.env;
    const resolved = Object.fromEntries(entries.map((item) => [item.name, expand(item.value)]));
    const server: ResolvedServer =
      transport.type === "http"
        ? { name, type: "http", url: expand(transport.url), headers: resolved }
        : {
            name,
            type: "stdio",
            command: expand(transport.command),
            ...(transport.onDemand ? { onDemand: true } : {}),
            args: transport.args.map(expand),
            env: { ...resolved, NOT_CODEX_THREAD_ID: threadId, NOT_CODEX_MCP_SERVER: "1" },
          };
    if (missing) continue;
    if (server.type === "http") {
      const target = URL.parse(server.url);
      if (
        !target ||
        !["http:", "https:"].includes(target.protocol) ||
        target.username ||
        target.password ||
        Object.values(server.headers).some((value) => /[\r\n]/.test(value))
      )
        continue;
    }
    result.push(server);
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function allServers(session: Session): ManagedMcpServers {
  return [
    {
      name: "notcodex",
      type: "http",
      url: session.endpoint,
      headers: { Authorization: session.authorizationHeader },
    },
    ...(session.servers ?? []),
  ];
}

export function acpMcpServers(session: Session) {
  const variables = (record: Record<string, string>) =>
    Object.entries(record).map(([name, value]) => ({ name, value }));
  return allServers(session).map((s) =>
    s.type === "http"
      ? { name: s.name, type: "http" as const, url: s.url, headers: variables(s.headers) }
      : { name: s.name, command: s.command, args: s.args, env: variables(s.env) },
  );
}

export function claudeMcpServers(session: Session) {
  return Object.fromEntries(
    allServers(session).map((server) => [
      server.name,
      server.type === "http"
        ? { type: server.type, url: server.url, headers: server.headers }
        : { type: server.type, command: server.command, args: server.args, env: server.env },
    ]),
  );
}

export function openCodeMcpServers(session: Session) {
  return allServers(session).map((s) => ({
    name: s.name,
    config:
      s.type === "http"
        ? { type: "remote" as const, url: s.url, headers: s.headers, oauth: false as const }
        : { type: "local" as const, command: [s.command, ...s.args], environment: s.env },
  }));
}

// Codex merges each dotted override into the workspace config. A URL and a
// command under the same key would invalidate the entire conversation.
export function codexMcpConfig(
  session: Pick<Session, "servers" | "endpoint" | "disabledSkills">,
  native: unknown,
) {
  const existing = new Map(Object.entries(native && typeof native === "object" ? native : {}));
  const managed = session.servers ?? [];
  let name = "notcodex";
  for (let index = 2; existing.has(name) || managed.some((s) => s.name === name); index++)
    name = "notcodex_" + index;
  const config: Record<string, unknown> = {
    ...(session.disabledSkills?.length
      ? { skills: { config: session.disabledSkills.map((name) => ({ name, enabled: false })) } }
      : {}),
    ["mcp_servers." + name]: {
      url: session.endpoint,
      bearer_token_env_var: "NOT_CODEX_MCP_BEARER_TOKEN",
    },
  };
  for (const server of managed) {
    const own = existing.get(server.name);
    if (
      own &&
      typeof own === "object" &&
      (typeof Reflect.get(own, "command") === "string") !== (server.type === "stdio")
    )
      continue;
    config["mcp_servers." + server.name] =
      server.type === "stdio"
        ? { command: server.command, args: server.args, env: server.env }
        : server.gateway
          ? { url: server.url, bearer_token_env_var: "NOT_CODEX_MCP_BEARER_TOKEN" }
          : { url: server.url, http_headers: server.headers };
  }
  return { config, name };
}
