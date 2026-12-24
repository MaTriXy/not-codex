import {
  decodeOutputLine,
  peerOutputRoute,
  type PeerOutputRequest,
  peerQuestionsHeader,
  PeerQuestionResult,
  type PeerQuestion,
  TaskResult,
  type PeerTaskOperation,
} from "./TaskProtocol.ts";
import {
  ExecutionEnvironmentDescriptor,
  PeerLinkError,
  PeerAccess,
  type PeerLinkCreateInput,
  TrimmedNonEmptyString,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  UrlParams,
} from "effect/unstable/http";
import { linkRedirect, linkSoftware, peerCrypto } from "./PeerAuth.ts";
import { PeerCapabilities, type CapabilityInput } from "../orchestration-v2/DelegationCatalog.ts";

export const failure = (reason: PeerLinkError["reason"], message: string) =>
  new PeerLinkError({ reason, message });
const isLinkError = Schema.is(PeerLinkError);
const incompatible = failure(
  "incompatible",
  "The address did not return a compatible Not Codex environment.",
);
const unreachable = failure("unreachable", "Could not reach the linked environment.");
const refused = failure(
  "pairing_rejected",
  "The environment refused the link. Check the code and access level.",
);
const expired = failure("expired", "The link expired or was revoked. Pair the environment again.");
const local = (host: string) =>
  host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
export function peerOrigin(raw: string) {
  const url = URL.parse(raw);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    return;
  const host = url.hostname;
  if (
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      (local(host) || host.endsWith(".ts.net") || host.startsWith("[fd7a:115c:a1e0:")))
  )
    return url.origin;
}

const registered = Schema.Struct({ client_id: TrimmedNonEmptyString });
const decision = Schema.Struct({ redirectTo: TrimmedNonEmptyString });
const issued = Schema.Struct({
  access_token: Schema.RedactedFromValue(TrimmedNonEmptyString),
  token_type: Schema.Literal("Bearer"),
  expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31536000 })),
  scope: PeerAccess,
});
const capabilities = Schema.Struct({
  result: Schema.Struct({ structuredContent: PeerCapabilities }),
});
const form = (values: Record<string, string>) => HttpBody.urlParams(UrlParams.fromInput(values));
const decode = <A, I>(schema: Schema.Codec<A, I>) => {
  const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return ({ text }: { text: string }) => parse(text).pipe(Effect.mapError(() => incompatible));
};
const decodeExecutionEnvironmentDescriptor = decode(ExecutionEnvironmentDescriptor);
const decodeRegistered = decode(registered);
const decodeDecision = decode(decision);
const decodeIssued = decode(issued);
const decodeQuestion = decode(
  Schema.Union([
    Schema.Struct({ result: Schema.Struct({ structuredContent: PeerQuestionResult }) }),
    Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) }),
  ]),
);
const decodeTask = decode(
  Schema.Union([
    Schema.Struct({ result: Schema.Struct({ structuredContent: TaskResult }) }),
    Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) }),
  ]),
);
const decodeCapabilities = decode(capabilities);

// Bound a line before splitting it. A peer may omit the newline or split a
// UTF-8 character across chunks. A heartbeat is encoded as JSON null.
export function decodeTaskOutput<E>(body: Stream.Stream<Uint8Array, E>, history = false) {
  return Stream.suspend(() => {
    const limit = history ? 1_310_720 : 196608;
    let size = 0;
    return body.pipe(
      Stream.mapEffect((chunk) => {
        for (const byte of chunk) {
          if (byte === 10) size = 0;
          else if (++size > limit) return Effect.fail(incompatible);
        }
        return Effect.succeed(chunk);
      }),
      Stream.decodeText(),
      Stream.splitLines,
      Stream.mapEffect((line) => decodeOutputLine(line).pipe(Effect.mapError(() => incompatible))),
      Stream.timeoutOrElse({ duration: "15 seconds", orElse: () => Stream.fail(unreachable) }),
      Stream.mapError((cause) => (isLinkError(cause) ? cause : unreachable)),
    );
  });
}

export const makePeerClient = Effect.gen(function* () {
  const { random, digest } = yield* peerCrypto;
  const http = yield* HttpClient.HttpClient;
  const send = (
    origin: string,
    path: string,
    body?: HttpBody.HttpBody,
    headers?: Record<string, string>,
  ) =>
    Effect.gen(function* () {
      const req = body
        ? HttpClientRequest.post(origin + path, { body, ...(headers ? { headers } : {}) })
        : HttpClientRequest.get(origin + path);
      const response = yield* http.execute(req);
      if (response.status === 401 || response.status === 403) return yield* expired;
      if (response.status >= 400 && response.status < 500)
        return yield* path.startsWith("/oauth/") ? refused : incompatible;
      if (response.status < 200 || response.status > 299) return yield* unreachable;
      // Bound the reply even if the peer sends a chunked response.
      let size = 0;
      const text = yield* response.stream.pipe(
        Stream.mapEffect((chunk) => {
          size += chunk.length;
          return size > 2097152 ? Effect.fail(incompatible) : Effect.succeed(chunk);
        }),
        Stream.decodeText(),
        Stream.mkString,
      );
      return { text, sessionId: response.headers["mcp-session-id"] };
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.timeout(local(new URL(origin).hostname) ? "3 seconds" : "10 seconds"),
      Effect.mapError((e) => (isLinkError(e) ? e : unreachable)),
    );
  const probe = (origin: string) =>
    send(origin, "/.well-known/notcodex/environment").pipe(
      Effect.flatMap(decodeExecutionEnvironmentDescriptor),
      Effect.filterOrFail(
        (d) => d.capabilities.linkedEnvironments === true,
        () => incompatible,
      ),
    );
  const pair = Effect.fn("PeerClient.pair")(function* (
    origin: string,
    input: PeerLinkCreateInput,
    name: string,
  ) {
    const registration = yield* send(
      origin,
      "/oauth/mcp/register",
      HttpBody.jsonUnsafe({
        client_name: name,
        software_id: linkSoftware,
        redirect_uris: [linkRedirect],
      }),
    ).pipe(Effect.flatMap(decodeRegistered));
    const verifier = yield* random;
    const state = yield* random;
    const client = {
      client_id: registration.client_id,
      redirect_uri: linkRedirect,
      resource: origin + "/mcp",
    };
    const approval = yield* send(
      origin,
      "/oauth/mcp/decision",
      HttpBody.jsonUnsafe({
        authorization: {
          ...client,
          response_type: "code",
          code_challenge_method: "S256",
          code_challenge: yield* digest(verifier),
          state,
        },
        decision: { _tag: "pairing-code", access: input.access, code: input.pairingCode },
      }),
    ).pipe(Effect.flatMap(decodeDecision));
    const url = URL.parse(approval.redirectTo);
    const code = url?.searchParams.get("code");
    if (
      !url ||
      url.origin + url.pathname !== linkRedirect ||
      url.searchParams.get("state") !== state ||
      !code
    )
      return yield* refused;
    const result = yield* send(
      origin,
      "/oauth/mcp/token",
      form({ ...client, grant_type: "authorization_code", code, code_verifier: verifier }),
    ).pipe(Effect.flatMap(decodeIssued));
    if (result.scope !== input.access) return yield* refused;
    return result;
  });
  const revoke = (origin: string, token: Redacted.Redacted<string>) =>
    send(origin, "/oauth/mcp/revoke", form({ token: Redacted.value(token) })).pipe(Effect.asVoid);
  const open = Effect.fn("PeerClient.open")(function* (
    origin: string,
    token: Redacted.Redacted<string>,
  ) {
    const post = (payload: object, sessionId?: string) =>
      send(origin, "/mcp", HttpBody.jsonUnsafe({ jsonrpc: "2.0", ...payload }), {
        [peerQuestionsHeader]: "1",
        authorization: "Bearer " + Redacted.value(token),
        accept: "application/json, text/event-stream",
        ...(sessionId ? { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" } : {}),
      });
    const { sessionId } = yield* post({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Not Codex", version: "1" },
      },
    });
    if (!sessionId) return yield* incompatible;
    yield* post({ method: "notifications/initialized" }, sessionId);
    return (payload: object) => post(payload, sessionId);
  });
  const inspect = Effect.fn("PeerClient.inspect")(function* (
    origin: string,
    token: Redacted.Redacted<string>,
    input: typeof CapabilityInput.Type,
  ) {
    const post = yield* open(origin, token);
    const response = yield* post({
      id: 2,
      method: "tools/call",
      params: { name: "orchestrator_capabilities", arguments: input },
    }).pipe(Effect.flatMap(decodeCapabilities));
    return response.result.structuredContent;
  });
  const task = Effect.fn("PeerClient.task")(function* (
    origin: string,
    token: Redacted.Redacted<string>,
    operation: PeerTaskOperation,
  ) {
    const post = yield* open(origin, token);
    const response = yield* post({ id: 2, method: "tools/call", params: operation }).pipe(
      Effect.flatMap(decodeTask),
    );
    if ("error" in response)
      return yield* failure(
        "disabled",
        "The other server refused this task. Check the project, provider and link grant.",
      );
    const value = response.result.structuredContent;
    if (
      value.taskId !== operation.arguments.taskId ||
      (operation.name === "notcodex_thread_send" &&
        (value.childThreadId !== operation.arguments.threadId ||
          !value.delivery ||
          !value.messageId)) ||
      !/^peer-task-[A-Za-z0-9_-]{43}$/.test(value.childThreadId) ||
      (value.pendingQuestionRequestIds &&
        (value.workState !== "needs_input" ||
          value.status !== "running" ||
          value.liveOwnerTaskId ||
          value.pendingQuestionRequestIds.length > 128 ||
          value.pendingQuestionRequestIds.some((id) => id.length > 512))) ||
      value.environmentId ||
      (value.summary?.length ?? 0) > 32000
    )
      return yield* incompatible;
    return value;
  });
  const question = Effect.fn("PeerClient.question")(function* (
    origin: string,
    token: Redacted.Redacted<string>,
    input: PeerQuestion,
  ) {
    const post = yield* open(origin, token);
    const reply = yield* post({
      id: 2,
      method: "tools/call",
      params: { name: "notcodex_pending_request", arguments: input },
    }).pipe(Effect.flatMap(decodeQuestion));
    if ("error" in reply)
      return yield* failure("disabled", "The question was closed or the link changed.");
    const answer = reply.result.structuredContent;
    if (
      input.action === "read"
        ? !("requestId" in answer) || answer.requestId !== input.requestId
        : !("sequence" in answer)
    )
      return yield* incompatible;
    return answer;
  });
  const output = (origin: string, token: Redacted.Redacted<string>, input: PeerOutputRequest) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const response = yield* http
          .execute(
            HttpClientRequest.post(origin + peerOutputRoute, {
              body: HttpBody.jsonUnsafe(input),
              headers: {
                authorization: "Bearer " + Redacted.value(token),
                accept: "application/x-ndjson",
              },
            }),
          )
          .pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError(() => unreachable),
          );
        if (
          response.status !== 200 ||
          response.headers["content-type"]?.split(";")[0] !== "application/x-ndjson"
        )
          return yield* incompatible;
        return decodeTaskOutput(response.stream, !!input.history).pipe(
          Stream.concat(Stream.fail(unreachable)),
        );
      }),
    ).pipe(Stream.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
  return { probe, pair, revoke, inspect, open, task, question, output };
}).pipe(Effect.provide(FetchHttpClient.layer));
