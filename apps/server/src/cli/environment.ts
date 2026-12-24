import { makeTaskGrant } from "../peer/TaskGrant.ts";
import {
  PeerLinkError,
  ProjectId,
  RuntimeMode,
  EnvironmentId,
  PeerAccess,
  PeerLinkCreateInput,
} from "@notcodex/contracts";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag, GlobalFlag } from "effect/unstable/cli";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { storageLayer } from "../auth/EnvironmentAuth.ts";
import { clientAdmin } from "../peer/PeerAuth.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { authLocationFlags, resolveCliAuthConfig, type CliAuthLocationFlags } from "./config.ts";

const encodeJson = Schema.encodeEffect(Schema.UnknownFromJsonString);
const decodeLink = Schema.decodeUnknownEffect(PeerLinkCreateInput);
const flags = { ...authLocationFlags, json: Flag.boolean("json").pipe(Flag.withDefault(false)) };
const target = Argument.string("environment-id").pipe(Argument.withSchema(EnvironmentId));
const run = <A, E>(
  config: CliAuthLocationFlags & { json: boolean },
  action: Effect.Effect<A, E, PeerLinks.PeerLinks | SqlClient.SqlClient>,
  format: (result: A) => string,
) =>
  Effect.gen(function* () {
    const settings = yield* resolveCliAuthConfig(config, yield* GlobalFlag.LogLevel);
    const services = PeerLinks.layer.pipe(
      Layer.provide(ServerEnvironment.layer),
      Layer.provideMerge(storageLayer),
      Layer.provide(ServerConfig.layer(settings)),
      Layer.provide(
        Layer.succeed(References.MinimumLogLevel, config.json ? "Error" : settings.logLevel),
      ),
    );
    const result = yield* action.pipe(Effect.provide(services));
    yield* Console.log(config.json ? yield* encodeJson(result) : format(result));
  });
const link = Command.make("link", {
  ...flags,
  url: Argument.string("url"),
  alternateUrls: Flag.string("url").pipe(
    Flag.atLeast(0),
    Flag.withDescription("Another address for this environment."),
  ),
  expected: Flag.string("environment-id").pipe(Flag.withSchema(EnvironmentId), Flag.optional),
  pairingCode: Flag.redacted("pairing-code").pipe(
    Flag.withDescription("Use - to read the pairing code from standard input."),
  ),
  access: Flag.choice("access", PeerAccess.literals).pipe(
    Flag.withDefault("approval-required" as const),
  ),
}).pipe(
  Command.withDescription("Link a Not Codex environment using its one-time pairing code."),
  Command.withHandler((input) =>
    Effect.gen(function* () {
      const code = Redacted.value(input.pairingCode);
      const pairingCode =
        code === "-"
          ? yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)
          : code;
      const request = yield* decodeLink({
        url: input.url,
        alternateUrls: input.alternateUrls,
        access: input.access,
        pairingCode,
        ...(Option.isSome(input.expected) ? { expectedEnvironmentId: input.expected.value } : {}),
      }).pipe(Effect.mapError(() => new InvalidLinkInput({})));
      yield* run(
        input,
        PeerLinks.PeerLinks.use((p) => p.link(request)),
        (row) => "Linked " + row.environmentId + " (" + row.access + ").",
      );
    }),
  ),
);
class InvalidLinkInput extends Schema.TaggedErrorClass<InvalidLinkInput>()("InvalidLinkInput", {}) {
  override get message() {
    return "Provide the environment address and a valid pairing code.";
  }
}
const list = Command.make("list", flags).pipe(
  Command.withDescription("Check linked environments."),
  Command.withHandler((input) =>
    run(
      input,
      PeerLinks.PeerLinks.use((p) => p.list),
      (rows) =>
        rows.map((r) => [r.environmentId, r.status, r.access, r.label].join("\t")).join("\n") ||
        "No linked environments.",
    ),
  ),
);
const inspect = Command.make("inspect", {
  ...flags,
  target,
  search: Flag.string("search").pipe(Flag.optional),
  refresh: Flag.boolean("refresh").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Show projects and providers available through a link."),
  Command.withHandler((input) =>
    run(
      input,
      PeerLinks.PeerLinks.use((p) =>
        p.inspect(input.target, {
          search: Option.getOrUndefined(input.search),
          refresh: input.refresh,
        }),
      ),
      (row) =>
        [
          row.label + " (" + row.access + ")",
          ...(row.clientId ? ["Client ID: " + row.clientId] : []),
          row.taskProjectId ? "Task project: " + row.taskProjectId : "Discovery only",
          ...row.projects.map((p) => p.projectId + "\t" + p.title),
          ...row.providers.map(
            (p) => p.providerInstanceId + "\t" + p.models.map((m) => m.id).join(", "),
          ),
        ].join("\n"),
    ),
  ),
);
const unlink = Command.make("unlink", { ...flags, target }).pipe(
  Command.withDescription("Remove a link and end its remote session."),
  Command.withHandler((input) =>
    run(
      input,
      PeerLinks.PeerLinks.use((p) => p.unlink(input.target)),
      (result) =>
        !result.removed
          ? "No matching link."
          : result.endedThere
            ? "Link removed on both environments."
            : "Local link removed. Check the remote client list.",
    ),
  ),
);
const clients = Command.make("clients", flags).pipe(
  Command.withDescription("List incoming links."),
  Command.withHandler((input) =>
    run(
      input,
      clientAdmin.pipe(Effect.flatMap((admin) => admin.list)),
      (rows) =>
        rows
          .map((r) =>
            [
              r.id,
              r.access,
              r.name,
              r.taskProjectId ?? "-",
              r.taskAccess ?? "discovery only",
              r.historyEnabled ? "thread history shared" : "history off",
            ].join("\t"),
          )
          .join("\n") || "No linked clients.",
    ),
  ),
);
const allow = Command.make("allow", {
  ...flags,
  id: Argument.string("client-id"),
  project: Argument.string("project-id").pipe(Argument.withSchema(ProjectId)),
  access: Flag.choice("access", RuntimeMode.literals),
}).pipe(
  Command.withDescription(
    "Allow one incoming client to start tasks in one project. Revoke and pair again to change this grant.",
  ),
  Command.withHandler((input) =>
    run(
      input,
      makeTaskGrant.pipe(
        Effect.flatMap((g) => g.allow(input.id, input.project, input.access)),
        Effect.filterOrFail(
          Boolean,
          () =>
            new PeerLinkError({
              reason: "disabled",
              message:
                "Check the client, project and access level. Existing grants cannot be replaced.",
            }),
        ),
      ),
      () => "Task access granted.",
    ),
  ),
);
const history = Command.make("history", {
  ...flags,
  id: Argument.string("client-id"),
  project: Argument.string("project-id").pipe(Argument.withSchema(ProjectId)),
  sharing: Flag.choice("sharing", ["on", "off"]),
}).pipe(
  Command.withDescription(
    "Share or hide all past and future messages, plans and activity summaries in threads delegated by this client.",
  ),
  Command.withHandler((input) =>
    run(
      input,
      makeTaskGrant.pipe(
        Effect.flatMap((g) => g.setHistory(input.id, input.project, input.sharing === "on")),
        Effect.filterOrFail(
          Boolean,
          () =>
            new PeerLinkError({
              reason: "disabled",
              message: "Check the client and project grant.",
            }),
        ),
      ),
      () => (input.sharing === "on" ? "Thread history shared." : "Thread history hidden."),
    ),
  ),
);
const revoke = Command.make("revoke", { ...flags, id: Argument.string("client-id") }).pipe(
  Command.withDescription("End an incoming link."),
  Command.withHandler((input) =>
    run(input, clientAdmin.pipe(Effect.flatMap((admin) => admin.revoke(input.id))), (ok) =>
      ok ? "Client revoked." : "No matching client.",
    ),
  ),
);
export const environmentCommand = Command.make("environment").pipe(
  Command.withDescription("Manage linked Not Codex environments."),
  Command.withSubcommands([link, list, inspect, unlink, clients, allow, history, revoke]),
);
