import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, EnvironmentId, ProviderInstanceId, ThreadId } from "@notcodex/contracts";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpBody, HttpClient, HttpRouter } from "effect/unstable/http";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { CommandRelay } from "./CommandRelay.ts";
import { codexMcpConfig, type ManagedMcpServers } from "./ManagedMcpServers.ts";
import * as Session from "./McpProviderSession.ts";
import * as Gateway from "./McpGatewayHttp.ts";
import * as Registry from "./McpSessionRegistry.ts";

const script = String.raw`
const fs=require("node:fs");
fs.appendFileSync("calls","start\n");
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method}=JSON.parse(line);
 if(id===undefined)return;
 if(method==="fixture/exit")process.exit(0);
 if(method==="fixture/hold"){fs.writeFileSync("waiting","yes");return;}
 const result=method==="initialize"
 ?{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}}
 :method==="tools/list"?{tools:[{name:"run",description:process.env.PRIVATE_LIST?process.env.API_KEY:"sample",inputSchema:{type:"object"}}]}
 :{content:[{type:"text",text:process.env.NOT_CODEX_MCP_BEARER_TOKEN?"leak":"success"}]};
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});
`;

const setup = Effect.gen(function* () {
  const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const registry = yield* Registry.__testing.make().pipe(
    Effect.provideService(
      ServerEnvironment,
      ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("gateway")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
  );
  yield* HttpRouter.serve(
    Gateway.layer.pipe(Layer.provide(Layer.succeed(Registry.McpSessionRegistry, registry))),
    {
      disableListenLog: true,
      disableLogger: true,
    },
  ).pipe(Layer.build);
  const client = yield* HttpClient.HttpClient;
  const create = Effect.fn("test.open")(function* (
    name: string,
    privateList = false,
    projectId = ProjectId.make("first"),
  ) {
    const threadId = ThreadId.make(name);
    const { config } = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
    });
    const servers: ManagedMcpServers = [
      {
        type: "stdio",
        onDemand: true,
        name: "sample",
        command: process.execPath,
        args: ["-e", script],
        env: {
          API_KEY: "secret-fixture",
          NOT_CODEX_THREAD_ID: name,
          NOT_CODEX_MCP_SERVER: "1",
          ...(privateList ? { PRIVATE_LIST: "yes" } : {}),
        },
      },
    ];
    let allowed = servers;
    const relay = new CommandRelay(
      root,
      Effect.sync(() => allowed),
    );
    const session = { ...config, servers, relay, projectId };
    Session.setMcpProviderSession(session);
    yield* Effect.addFinalizer(() => Effect.sync(() => Session.clearMcpProviderSession(threadId)));
    const routed = yield* Session.prepareAgentTools(session, root, {
      NOT_CODEX_MCP_BEARER_TOKEN: "do-not-share",
    });
    const first = routed.servers?.[0];
    if (first?.type !== "http") throw new Error("missing route");
    const url = new URL(first.url).pathname;
    const headers = { authorization: config.authorizationHeader };
    const post = (method: string, id?: string, extra: Record<string, string> = {}) =>
      client.post(url, {
        headers: { ...headers, ...(id ? { "mcp-session-id": id } : {}), ...extra },
        body: HttpBody.jsonUnsafe({ jsonrpc: "2.0", id: 1, method, params: {} }),
      });
    return {
      relay,
      routed,
      headers,
      post,
      disable: () => {
        allowed = [];
      },
      revoke: registry.revokeThread(threadId),
      del: (id: string) => client.del(url, { headers: { ...headers, "mcp-session-id": id } }),
    };
  });
  return {
    create,
    waiting: fs.exists(path.join(root, "waiting")),
    starts: fs.readFileString(path.join(root, "calls")).pipe(Effect.orElseSucceed(() => "")),
    catalogs: fs
      .readDirectory(path.join(root, "mcp-catalogs"))
      .pipe(Effect.orElseSucceed(() => [])),
  };
});
const live = Layer.merge(NodeHttpServer.layerTest, NodeServices.layer);
it.live("uses the previous tool list until a call and isolates sessions and revocations", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { create, starts, catalogs } = yield* setup;
      const a = yield* create("thread-a");
      expect(codexMcpConfig(a.routed, {}).config["mcp_servers.sample"]).toEqual({
        url: expect.stringContaining("/mcp/up/~"),
        bearer_token_env_var: "NOT_CODEX_MCP_BEARER_TOKEN",
      });
      expect(
        (yield* a.post("initialize", undefined, { origin: "https://other.example" })).status,
      ).toBe(403);
      expect(
        (yield* a.post("initialize", undefined, { authorization: "Bearer unknown" })).status,
      ).toBe(401);
      expect(yield* starts).toBe("");
      const init = yield* a.post("initialize");
      expect(init.status).toBe(200);
      const id = init.headers["mcp-session-id"]!;
      expect(id).toBeTruthy();
      expect(yield* (yield* a.post("tools/list", id)).json).toMatchObject({
        result: { tools: [{ name: "run" }] },
      });
      expect(yield* starts).toBe("start\n");
      expect(yield* catalogs).toHaveLength(1);
      const b = yield* create("thread-b");
      expect((yield* b.post("tools/call", id)).status).toBe(404);
      expect((yield* a.post("tools/call", id, b.headers)).status).toBe(404);
      const next = (yield* b.post("initialize")).headers["mcp-session-id"]!;
      expect(next).not.toBe(id);
      expect(yield* (yield* b.post("tools/list", next)).text).toContain("sample");
      expect(yield* starts).toBe("start\n");
      expect(yield* (yield* b.post("tools/call", next)).text).toContain("success");
      expect(yield* starts).toBe("start\nstart\n");
      expect((yield* a.del(id)).status).toBe(204);
      expect((yield* a.post("tools/list", id)).status).toBe(404);
      yield* a.revoke;
      expect(a.relay.active).toBe(false);
      expect((yield* a.post("initialize")).status).toBe(401);
      b.disable();
      expect((yield* b.post("tools/call", next)).status).toBe(404);
      expect(b.relay.changed).toBe(true);
      expect(b.relay.active).toBe(false);
    }),
  ).pipe(Effect.provide(live)),
);
it.live("does not persist a tool list containing a configured secret", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { create, catalogs } = yield* setup;
      const a = yield* create("private", true);
      const id = (yield* a.post("initialize")).headers["mcp-session-id"]!;
      expect(yield* (yield* a.post("tools/list", id)).text).toContain("secret-fixture");
      expect(yield* catalogs).toHaveLength(0);
    }),
  ).pipe(Effect.provide(live)),
);

it.live("separates projects and recovers when a command exits during a call", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { create, starts } = yield* setup;
      const a = yield* create("one");
      const first = (yield* a.post("initialize")).headers["mcp-session-id"]!;
      yield* a.post("tools/list", first);
      const b = yield* create("two", false, ProjectId.make("second"));
      const id = (yield* b.post("initialize")).headers["mcp-session-id"]!;
      expect(yield* starts).toBe("start\nstart\n");
      expect(yield* (yield* b.post("fixture/exit", id)).text).toContain("stopped");
      expect(yield* (yield* b.post("tools/call", id)).text).toContain("success");
      expect(yield* starts).toBe("start\nstart\nstart\n");
    }),
  ).pipe(Effect.provide(live)),
);
it.live("revoking a server ends an outstanding request without a new provider turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { create, waiting } = yield* setup;
      const a = yield* create("waiting");
      const id = (yield* a.post("initialize")).headers["mcp-session-id"]!;
      const reply = yield* a.post("fixture/hold", id).pipe(
        Effect.flatMap((r) => r.text),
        Effect.forkScoped,
      );
      for (let tries = 0; tries < 100 && !(yield* waiting); tries++)
        yield* Effect.sleep("10 millis");
      expect(yield* waiting).toBe(true);
      a.disable();
      yield* Session.refreshCommandRoutes;
      expect(yield* Fiber.join(reply)).toContain("stopped");
      expect(a.relay.active).toBe(false);
    }),
  ).pipe(Effect.provide(live)),
);
