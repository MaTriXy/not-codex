import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceEnvironmentVariable } from "./providerInstance.ts";

// Providers use these names in dotted config keys and as tool prefixes.
export const McpServerNameMaxLength = 48;
export const McpServerName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(McpServerNameMaxLength),
  Schema.isPattern(/^[a-z][a-z0-9_-]*$/),
  Schema.makeFilter((name: string) =>
    ["notcodex", "notcodex-direct", "constructor", "prototype"].includes(name)
      ? "Reserved server name"
      : true,
  ),
);
const Header = Schema.Struct({
  ...ProviderInstanceEnvironmentVariable.fields,
  name: TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
  value: Schema.String.check(Schema.isPattern(/^[^\r\n]*$/)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
});
const unique = Schema.makeFilter(
  (entries: readonly { readonly name: string }[]) =>
    new Set(entries.map((item) => item.name.toLowerCase())).size === entries.length ||
    "Duplicate variable or header name",
);
export const McpServerTransport = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: TrimmedNonEmptyString,
    // Omitted on older servers, which start directly with the agent.
    onDemand: Schema.optionalKey(Schema.Boolean),
    args: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    env: Schema.Array(ProviderInstanceEnvironmentVariable)
      .check(unique)
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  }),
  Schema.Struct({
    type: Schema.Literal("http"),
    url: TrimmedNonEmptyString.check(Schema.isPattern(/^https?:\/\/[^\s]+$/i)),
    headers: Schema.Array(Header)
      .check(unique)
      .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  }),
]);
export type McpServerTransport = typeof McpServerTransport.Type;
export const McpServerConfig = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  transport: McpServerTransport,
});
export type McpServerConfig = typeof McpServerConfig.Type;
export const McpServers = Schema.Record(McpServerName, McpServerConfig);
export type McpServers = typeof McpServers.Type;

// Without a transport, a project can only switch an existing device server.
export const McpServerProjectOverride = Schema.Struct({
  enabled: McpServerConfig.fields.enabled,
  transport: Schema.optionalKey(McpServerTransport),
});
export type McpServerProjectOverride = typeof McpServerProjectOverride.Type;
// Use exact names. OpenCode interprets * and ? as permission patterns.
export const SkillName = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[^*?\\\r\n]+$/),
  Schema.makeFilter((name: string) => name.toLowerCase() !== "__proto__" || "Reserved skill name"),
);
export const SkillSwitch = Schema.Struct({
  name: SkillName,
  enabled: Schema.NullOr(Schema.Boolean),
});
export type SkillSwitch = typeof SkillSwitch.Type;
export const ProjectSettingsOverrides = Schema.Struct({
  disabledSkills: Schema.optionalKey(Schema.Record(SkillName, Schema.Boolean)),
  mcpServers: Schema.optionalKey(Schema.Record(McpServerName, McpServerProjectOverride)),
});
export type ProjectSettingsOverrides = typeof ProjectSettingsOverrides.Type;

// This value travels in thread history. Never put transports or credentials here.
export const ThreadToolOverrides = Schema.Struct({
  skills: Schema.optionalKey(Schema.Record(SkillName, Schema.Boolean)),
  mcpServers: Schema.optionalKey(Schema.Record(McpServerName, Schema.Boolean)),
});
export type ThreadToolOverrides = typeof ThreadToolOverrides.Type;

export const AgentMcpServerSource = Schema.Struct({
  /** The agent, as the user knows it: "Claude", "Codex", "Cursor". */
  agent: Schema.String,
  /** The config file, with the home folder written as `~`. */
  file: Schema.String,
  /** The folder of the one project the agent loads it in. */
  project: Schema.optionalKey(Schema.String),
  /** Switched off in that agent's config. */
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type AgentMcpServerSource = typeof AgentMcpServerSource.Type;

/**
 * A server an agent loads from its own config, as Not Codex would save it. Written environment and
 * header values stay behind: they are left empty and sensitive for the user to enter, while
 * `${NAME}` references come along as they are.
 */
export const AgentMcpServer = Schema.Struct({
  /** The agent's name for it, which Not Codex may not accept as is. */
  name: Schema.String,
  /** Absent when Not Codex can't run it: `sse` servers predate the HTTP transport Not Codex speaks. */
  transport: Schema.optionalKey(McpServerTransport),
  unsupported: Schema.optionalKey(Schema.Literals(["sse", "manual"])),
  /** Variables and headers whose written values the user enters again. */
  valuesToEnter: Schema.Array(Schema.String),
  /** Settings Not Codex keeps no place for, such as a working folder or timeouts. */
  dropped: Schema.Array(Schema.String),
  sources: Schema.Array(AgentMcpServerSource),
});
export type AgentMcpServer = typeof AgentMcpServer.Type;

export const AgentMcpServers = Schema.Struct({ servers: Schema.Array(AgentMcpServer) });
export type AgentMcpServers = typeof AgentMcpServers.Type;
