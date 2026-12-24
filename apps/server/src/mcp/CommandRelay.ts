import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import type { ManagedMcpServers } from "./ManagedMcpServers.ts";
import type { McpProviderSessionConfig } from "./McpProviderSession.ts";
import { digest, lastingVariables, openCatalogRoute } from "./StdioCatalog.ts";
import { connectStdio, makeSharedStdioRoute, StdioRoutes } from "./StdioMcp.ts";

/** One relay per provider credential. Only server-side adapter code can register a command. */
export class CommandRelay {
  private readonly routes = new StdioRoutes();
  private ended = false;
  private stale = false;
  private readonly stateDir: string;
  private readonly read: Effect.Effect<ManagedMcpServers>;
  constructor(stateDir: string, read: Effect.Effect<ManagedMcpServers>) {
    this.stateDir = stateDir;
    this.read = read;
  }
  get changed() {
    return this.stale;
  }
  get active() {
    return this.routes.size > 0;
  }
  close() {
    this.ended = true;
    this.routes.closeWhere(() => true);
  }
  readonly refresh = Effect.gen({ self: this }, function* () {
    if (!this.active) return;
    const allowed = yield* this.read;
    this.routes.closeWhere((route) => {
      if (allowed.some((server) => Equal.equals(server, route.transport))) return false;
      this.stale = true;
      return true;
    });
  });
  resolve(id: string) {
    return this.refresh.pipe(Effect.map(() => this.routes.get(id)));
  }
  prepare(session: McpProviderSessionConfig, cwd: string, environment: NodeJS.ProcessEnv) {
    return Effect.forEach(session.servers ?? [], (server) => {
      if (server.type !== "stdio" || !server.onDemand) return Effect.succeed(server);
      const env: NodeJS.ProcessEnv = { ...environment, ...server.env };
      // A command has its own environment. Never inherit the agent's gateway credential.
      delete env.NOT_CODEX_MCP_BEARER_TOKEN;
      const key = [session.providerInstanceId, session.projectId, cwd];
      const id = "~" + digest([key, lastingVariables(env), server]);
      return Effect.gen({ self: this }, function* () {
        if (!this.routes.has(id) && !this.ended) {
          const target = { name: server.name, transport: server };
          const open = openCatalogRoute({
            server: target,
            session,
            key,
            environment: env,
            stateDir: this.stateDir,
            connect: (push) =>
              Effect.runPromise(
                connectStdio(target, cwd, env, push).pipe(Effect.provide(NodeServices.layer)),
              ),
          }).pipe(Effect.provide(NodeServices.layer));
          const route = yield* makeSharedStdioRoute(target, open);
          if (this.ended || this.routes.has(id)) route.close();
          else this.routes.set(id, route);
        }
        return {
          name: server.name,
          type: "http" as const,
          gateway: true as const,
          url: session.endpoint + "/up/" + id,
          headers: { Authorization: session.authorizationHeader },
        };
      });
    });
  }
}
