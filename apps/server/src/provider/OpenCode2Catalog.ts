import { parseSemver } from "@notcodex/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Data from "effect/Data";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/unstable/http";

interface Server {
  readonly url: string;
  readonly serverPassword?: string;
}
export function openCodeAuthHeaders(password: string | undefined) {
  return password
    ? { Authorization: "Basic " + Buffer.from("opencode:" + password, "utf8").toString("base64") }
    : {};
}
export const isOpenCode2 = (version: string) => (parseSemver(version)?.major ?? 0) >= 2;
const Info = Schema.Struct({ version: Schema.String, pid: Schema.Int });
const ModelId = Schema.Struct({ providerID: Schema.NonEmptyString, id: Schema.NonEmptyString });
const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      ...ModelId.fields,
      name: Schema.NonEmptyString,
      variants: Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })),
    }),
  ),
});
const Providers = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
const DefaultModel = Schema.Struct({ data: ModelId });
const Skills = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      name: Schema.String,
      path: Schema.NonEmptyString,
      description: Schema.optional(Schema.String),
    }),
  ),
});
const Commands = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      name: Schema.NonEmptyString,
      description: Schema.optional(Schema.String),
    }),
  ),
});

class ProbeError extends Data.TaggedError("OpenCode2ProbeError")<{ readonly detail: string }> {
  override get message() {
    return this.detail;
  }
}
const read = <A, I>(
  server: Server,
  path: string,
  schema: Schema.Codec<A, I>,
  directory?: string,
) => {
  const error = new ProbeError({ detail: "Failed to read the OpenCode 2 " + path + " response." });
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(server.url.replace(/\/+$/, "") + "/api/" + path, {
      headers: openCodeAuthHeaders(server.serverPassword),
      ...(directory !== undefined ? { urlParams: { "location[directory]": directory } } : {}),
    });
    if (
      response.status !== 200 ||
      response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
    ) {
      return yield* error;
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response);
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.timeout("5 seconds"),
    Effect.mapError(() => error),
  );
};
export const verifyInfo = (server: Server) =>
  read(server, "info", Info).pipe(
    Effect.flatMap(({ version, pid }) =>
      pid > 0 && isOpenCode2(version)
        ? Effect.succeed(version)
        : Effect.fail(new ProbeError({ detail: "Invalid OpenCode 2 server identity." })),
    ),
  );

export const readCatalog = Effect.fn("OpenCode2Catalog.readCatalog")(function* (
  server: Server,
  directory: string,
) {
  const models = read(server, "model", Models, directory);
  // A new workspace can answer before its providers have registered.
  const first = yield* models;
  const catalog = first.data.length
    ? first
    : yield* Effect.sleep("250 millis").pipe(Effect.andThen(models));
  const [providers, preferred, skills, commands] = yield* Effect.all(
    [
      read(server, "provider", Providers, directory).pipe(
        Effect.timeout("3 seconds"),
        Effect.orElseSucceed(() => ({ data: [] })),
      ),
      read(server, "model/default", DefaultModel, directory).pipe(
        Effect.timeout("1 second"),
        Effect.orElseSucceed(() => undefined),
      ),
      read(server, "skill", Skills, directory).pipe(Effect.orElseSucceed(() => ({ data: [] }))),
      read(server, "command", Commands, directory).pipe(Effect.orElseSucceed(() => ({ data: [] }))),
    ],
    { concurrency: "unbounded" },
  );
  const names = new Map(providers.data.map((p) => [p.id, p.name] as const));
  const selected =
    catalog.data.find(
      (m) => m.id === preferred?.data.id && m.providerID === preferred.data.providerID,
    ) ?? catalog.data[0];
  return {
    models: catalog.data.map((m) => ({
      slug: m.providerID + "/" + m.id,
      name: m.name,
      subProvider: names.get(m.providerID) ?? m.providerID,
      isDefault: m === selected,
      providerID: m.providerID,
      variants: m.variants.map((v) => v.id),
    })),
    skills: skills.data.map((skill) => ({
      name: skill.id,
      enabled: true,
      path: skill.path === "/builtin/" + skill.id + ".md" ? "skill://" + skill.id : skill.path,
      ...(skill.description
        ? { description: skill.description, shortDescription: skill.description }
        : {}),
    })),
    slashCommands: [
      ...new Map(
        commands.data.map(
          (c) =>
            [
              c.name,
              { name: c.name, ...(c.description ? { description: c.description } : {}) },
            ] as const,
        ),
      ).values(),
    ],
  };
});
