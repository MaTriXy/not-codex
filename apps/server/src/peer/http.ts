import { taskOutputRoute } from "./TaskOutput.ts";
import { makeIncomingTasks } from "./IncomingTasks.ts";
import {
  peerQuestionsHeader,
  peerTaskReply,
  PeerQuestionOperation,
  PeerQuestionResult,
  PeerTaskOperation,
  TaskResult,
} from "./TaskProtocol.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest as Request,
  HttpServerResponse as Response,
} from "effect/unstable/http";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import {
  allowedModes,
  CapabilityInput,
  PeerCapabilities,
  describeProviderList,
  makeDelegationCatalog,
} from "../orchestration-v2/DelegationCatalog.ts";
import { Registration, Decision, Exchange, Revoke, PeerAuth, PeerDenied } from "./PeerAuth.ts";
import packageJson from "../../package.json" with { type: "json" };

const parseQuestion = Schema.decodeUnknownOption(PeerQuestionOperation);
const encodeQuestion = Schema.encodeEffect(Schema.fromJsonString(PeerQuestionResult));
const encodeTask = Schema.encodeEffect(Schema.fromJsonString(TaskResult));
const parseTask = Schema.decodeUnknownOption(PeerTaskOperation);
const encodeCapabilities = Schema.encodeEffect(Schema.fromJsonString(PeerCapabilities));
const noStore = { "cache-control": "no-store" };
const reply = (value: unknown, status = 200) =>
  Response.jsonUnsafe(value, { status, headers: noStore });
const invalid = () =>
  reply(
    {
      error: "invalid_request",
      error_description: "Check the pairing code, link settings and access level.",
    },
    400,
  );
const bounded = <E, R>(effect: Effect.Effect<Response.HttpServerResponse, E, R>) =>
  effect.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, FileSystem.Size(262144)),
    Effect.catch(() => Effect.succeed(invalid())),
  );
const checkResource = Effect.fn("Peer.checkResource")(function* (resource: string) {
  const request = yield* Request.HttpServerRequest;
  const url = URL.parse(resource);
  if (
    !url ||
    url.host !== request.headers.host?.toLowerCase() ||
    resource !== url.origin + "/mcp" ||
    (url.protocol !== "http:" && url.protocol !== "https:")
  )
    return yield* new PeerDenied({});
});

export const layer = Layer.unwrap(
  Effect.map(Effect.all([PeerAuth, SqlClient.SqlClient]), ([auth, sql]) =>
    Layer.mergeAll(
      taskOutputRoute(auth, sql),
      HttpRouter.add(
        "POST",
        "/oauth/mcp/register",
        bounded(
          Effect.gen(function* () {
            return reply(yield* auth.register(yield* Request.schemaBodyJson(Registration)), 201);
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/oauth/mcp/decision",
        bounded(
          Effect.gen(function* () {
            const decision = yield* Request.schemaBodyJson(Decision);
            yield* checkResource(decision.authorization.resource);
            return reply(yield* auth.decide(decision));
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/oauth/mcp/token",
        bounded(
          Effect.gen(function* () {
            const input = yield* Request.schemaBodyUrlParams(Exchange);
            yield* checkResource(input.resource);
            return reply(yield* auth.exchange(input));
          }),
        ),
      ),
      HttpRouter.add(
        "POST",
        "/oauth/mcp/revoke",
        bounded(
          Effect.gen(function* () {
            yield* auth.revoke((yield* Request.schemaBodyUrlParams(Revoke)).token);
            return Response.empty({ status: 200, headers: noStore });
          }),
        ),
      ),
    ),
  ),
);

const rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.String,
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  params: Schema.optionalKey(Schema.Unknown),
});
const call = Schema.Struct({
  name: Schema.Literal("orchestrator_capabilities"),
  arguments: Schema.optionalKey(CapabilityInput),
});
const taskTools = [...PeerTaskOperation.members, PeerQuestionOperation].map((member) => ({
  name: member.fields.name.literal,
  inputSchema: Schema.toJsonSchemaDocument(member.fields.arguments).schema,
}));
const tools = [
  {
    name: "orchestrator_capabilities",
    description: "List providers and project IDs on this linked Not Codex environment.",
    inputSchema: {
      type: "object",
      properties: { search: { type: "string" }, refresh: { type: "boolean" } },
      additionalProperties: false,
    },
  },
];

// A linked environment never receives a provider invocation scope. Its
// client must still be authorized on every request, including session reuse.
export const makePeerHandler = Effect.gen(function* () {
  const auth = yield* PeerAuth;
  const environment = yield* ServerEnvironment;
  const catalog = yield* makeDelegationCatalog;
  const incoming = yield* makeIncomingTasks;
  return (token: string) =>
    bounded(
      Effect.gen(function* () {
        const session = yield* auth.authenticate(token).pipe(Effect.option);
        if (session._tag === "None") return reply({ error: "invalid_token" }, 401);
        const request = yield* Request.HttpServerRequest;
        if (request.method !== "POST") return Response.empty({ status: 405 });
        const { method, id, params } = yield* Request.schemaBodyJson(rpc);
        const envelope = { jsonrpc: "2.0", id: id ?? null };
        const result = (value: unknown) => reply({ ...envelope, result: value });
        const error = (code: number, message: string) =>
          reply({ ...envelope, error: { code, message } });
        const { id: clientId, access } = session.value;
        if (method === "initialize")
          return Response.jsonUnsafe(
            {
              ...envelope,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "Not Codex", version: packageJson.version },
              },
            },
            { headers: { ...noStore, "mcp-session-id": clientId } },
          );
        if (request.headers["mcp-session-id"] !== clientId)
          return reply({ error: "unknown_session" }, 404);
        if (method === "notifications/initialized") return Response.empty({ status: 202 });
        if (method === "ping") return result({});
        const grant = access === "read-only" ? undefined : yield* incoming.grants.read(clientId);
        if (method === "tools/list")
          return result({ tools: grant ? [...tools, ...taskTools] : tools });
        if (method !== "tools/call") return error(-32601, "Unknown method.");
        const question = parseQuestion(params);
        if (grant && question._tag === "Some") {
          const response = yield* incoming
            .question(clientId, question.value.arguments)
            .pipe(Effect.option);
          if (response._tag === "None") return error(-32602, "The linked question is unavailable.");
          return result({
            structuredContent: response.value,
            content: [{ type: "text", text: yield* encodeQuestion(response.value) }],
          });
        }
        const operation = parseTask(params);
        if (grant && operation._tag === "Some") {
          const response = yield* incoming
            .handle(clientId, operation.value)
            .pipe(Effect.match({ onFailure: () => undefined, onSuccess: (value) => value }));
          if (!response)
            return error(-32602, "The task is unavailable or outside this link grant.");
          const task = peerTaskReply(response, request.headers[peerQuestionsHeader] === "1");
          return result({
            structuredContent: task,
            content: [{ type: "text", text: yield* encodeTask(task) }],
          });
        }
        const tool = Schema.decodeUnknownOption(call)(params);
        if (tool._tag === "None") return error(-32602, "Unknown tool or invalid input.");
        const descriptor = yield* environment.getDescriptor;
        const input = tool.value.arguments;
        const entries = yield* catalog(input?.refresh === true);
        const modes = grant ? allowedModes(grant.mode, grant.mode) : [];
        const providers = describeProviderList(entries, modes, input?.search).map((provider) => ({
          ...provider,
          canRunChildTask: !!grant && provider.canRunChildTask,
          canRunCrossProviderChildTask: !!grant && provider.canRunCrossProviderChildTask,
        }));
        const projects = yield* incoming.grants.projects;
        const structuredContent = {
          environmentId: descriptor.environmentId,
          label: descriptor.label,
          access,
          providers,
          projects,
          clientId,
          remoteDelegation: !!grant,
          ...(grant ? { taskProjectId: grant.projectId } : {}),
        } satisfies typeof PeerCapabilities.Type;
        return result({
          structuredContent,
          content: [
            {
              type: "text",
              text: yield* encodeCapabilities(structuredContent),
            },
          ],
        });
      }),
    );
});
