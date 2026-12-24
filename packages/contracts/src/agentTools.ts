import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceEnvironmentVariable } from "./providerInstance.ts";

// Providers use these names in dotted config keys and as tool prefixes.
export const McpServerName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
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
