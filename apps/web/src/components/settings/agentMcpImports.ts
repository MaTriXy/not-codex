import {
  type AgentMcpServer,
  McpServerName,
  McpServerNameMaxLength,
  type McpServerTransport,
  type McpServers,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import { sameMcpAddress } from "@notcodex/shared/serverSettings";
const validMcpName = Schema.is(McpServerName);
const mcpServerNameBase = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+$/, "")
    .slice(0, McpServerNameMaxLength) || "server";

const numberedMcpServerName = (base: string, suffix: number) =>
  `${base.slice(0, McpServerNameMaxLength - String(suffix).length - 1)}-${suffix}`;

/** A name Not Codex accepts for a server an agent named `name`, unused among `taken`. */
export function suggestMcpServerName(name: string, taken: ReadonlySet<string>): string {
  const base = mcpServerNameBase(name);
  const free = (candidate: string) => !taken.has(candidate) && validMcpName(candidate);
  if (free(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = numberedMcpServerName(base, suffix);
    if (free(candidate)) return candidate;
  }
}

/** Whether `suggestMcpServerName` can pick `candidate` for a server an agent named `name`. */
function isSuggestedMcpServerName(name: string, candidate: string): boolean {
  if (!validMcpName(candidate)) return false;
  const base = mcpServerNameBase(name);
  const suffix = Number(/-(\d+)$/.exec(candidate)?.[1]);
  return candidate === base || (suffix >= 2 && candidate === numberedMcpServerName(base, suffix));
}
const variablesOf = (transport: McpServerTransport) =>
  transport.type === "stdio" ? transport.env : transport.headers;

// Variables or headers pair up one to one by name (HTTP header names ignore case), and `${NAME}`
// references by value too; a written value is re-entered on import, so it can't be compared.
function sameVariables(found: McpServerTransport, saved: McpServerTransport): boolean {
  const theirs = variablesOf(found);
  const remaining = [...variablesOf(saved)];
  if (remaining.length !== theirs.length) return false;
  const key = (name: string) => (found.type === "http" ? name.toLowerCase() : name);
  // Pair exact values first so a sensitive entry, which matches any value, can't take their partner.
  const ordered = [
    ...theirs.filter((variable) => !variable.sensitive),
    ...theirs.filter((variable) => variable.sensitive),
  ];
  return ordered.every((variable) => {
    const match = remaining.findIndex(
      (own) =>
        key(own.name) === key(variable.name) &&
        (variable.sensitive || own.value === variable.value),
    );
    if (match === -1) return false;
    remaining.splice(match, 1);
    return true;
  });
}

/**
 * Added when Not Codex has the server at the same address and variables under the agent's name, or the
 * `-<n>` name an import picks when that one is taken; a different server sharing the name is still
 * offered.
 */
export function hasAgentMcpServer(server: AgentMcpServer, configs: McpServers): boolean {
  const transport = server.transport;
  if (transport === undefined) return false;
  return Object.entries(configs).some(
    ([name, config]) =>
      isSuggestedMcpServerName(server.name, name) &&
      sameMcpAddress(transport, config.transport) &&
      sameVariables(transport, config.transport),
  );
}
