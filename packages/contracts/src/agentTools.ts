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
