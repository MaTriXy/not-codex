// oxlint-disable effecttsgo/node-builtin-import -- A real local server, so that the real client is under test.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import fixture from "../fixtures/open-kritt-v1.2.0.json" with { type: "json" };

type Json = Record<string, unknown>;
interface FakeScan extends Json {
  readonly id: string;
  status: string;
}
export interface FakeRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: Json | null;
}

const { responses, errors } = fixture;
/** `USER_STATUS_TRANSITIONS` of Open Kritt 1.2.0. */
const TRANSITIONS: Record<string, ReadonlyArray<string>> = {
  queued: ["stopped"],
  pending: ["stopped"],
  prewarming_cache: ["paused", "stopped"],
  running: ["paused", "stopped"],
  rate_limited: ["stopped"],
  paused: ["pending", "stopped"],
  post_processing: ["paused", "stopped"],
  stopped: ["pending"],
  failed: ["pending"],
};
const ENDED = new Set(["completed", "stopped", "failed"]);
const parse = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const print = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** Open Kritt 1.2.0 with the recorded answers. A test moves its scans, because no engine runs. */
export class FakeOpenKritt {
  readonly requests: Array<FakeRequest> = [];
  readonly scans = new Map<string, FakeScan>();
  readonly findings = new Map<string, ReadonlyArray<Json>>();
  token: string | null = null;
  /** Every request gets this status. */
  failWith: number | null = null;
  /** What happens to the next request to start a scan. */
  nextLaunch: "answer" | "lose-answer" | "lose-request" = "answer";
  onRequest: (request: FakeRequest) => void = () => {};
  private nextId = 100;

  sent(method: string, path = "") {
    return this.requests.filter(
      (request) => request.method === method && request.path.startsWith(path),
    );
  }

  update(id: string, changes: Json) {
    const scan = this.scans.get(id);
    if (scan === undefined) throw new Error(`No scan ${id}`);
    Object.assign(scan, changes);
  }

  /** Ends a scan with findings that repeat the recorded one, with changes. */
  complete(id: string, findings: ReadonlyArray<Json>) {
    const [template] = responses.findings;
    this.findings.set(
      id,
      findings.map((finding, index) => ({
        ...template,
        id: `${id}${index + 1}`,
        rank: index + 1,
        ...finding,
        scanId: id,
      })),
    );
    this.update(id, {
      status: "completed",
      progress: "100%",
      canonicalFindings: findings.length,
      findings: findings.length,
    });
  }

  answer(method: string, url: URL, body: Json | null): readonly [number, unknown] {
    const path = url.pathname;
    if (method === "GET") {
      switch (path) {
        case "/api/health":
          return [200, responses.health];
        case "/api/workflows":
          return [200, responses.workflows];
        case "/api/post-scripts":
          return [200, responses.postScripts];
        case "/api/agent-skills":
          return [200, responses.agentSkills];
        case "/api/severity-rankers":
          return [200, responses.severityRankers];
        case "/api/model-providers":
          return [200, responses.modelProviders];
        case "/api/model-catalog":
          return [200, responses.modelCatalog];
        case "/api/scans":
          return [200, this.page(url)];
      }
    }
    if (method === "POST" && path === "/api/scans") return this.create(body ?? {});
    const [, id = "", part] = /^\/api\/scans\/([^/]+)(\/vulnerabilities)?$/.exec(path) ?? [];
    const scan = this.scans.get(id);
    if (scan === undefined) return [404, errors.notFound.body];
    if (method === "GET") return [200, part === undefined ? scan : (this.findings.get(id) ?? [])];
    if (method === "PATCH" && TRANSITIONS[scan.status]?.includes(String(body?.status))) {
      scan.status = String(body?.status);
      return [200, scan];
    }
    return [500, errors.unauthorizedTransition.body];
  }

  private page(url: URL) {
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 20);
    const all = [...this.scans.values()].toReversed();
    return {
      ...responses.scans,
      items: all.slice((page - 1) * pageSize, page * pageSize),
      page,
      pageSize,
      totalItems: all.length,
      totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
    };
  }

  private create(body: Json): readonly [number, unknown] {
    const known = responses.workflows.some(({ id }) => id === body.workflowId);
    if (!known || typeof body.severity_ranker !== "string" || body.model === undefined) {
      return [422, errors.validation.body];
    }
    const busy = [...this.scans.values()].some(({ status }) => !ENDED.has(status));
    if (busy && body.launchPolicy === undefined) return [409, errors.launchPolicyRequired.body];
    const id = String(this.nextId++);
    const scan: FakeScan = {
      ...responses.scanCreated,
      id,
      status: "queued",
      repoKind: body.repo_kind,
      repoFull: body.repo_full,
      commitSha: body.commit_sha ?? null,
      model: body.model,
      configuration: body.configuration,
    };
    this.scans.set(id, scan);
    return [201, scan];
  }
}

/** Serves the fake on this computer until the scope closes. */
export const serveFakeOpenKritt = Effect.fnUntraced(function* (port = 0, host = "127.0.0.1") {
  const fake = new FakeOpenKritt();
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const url = new URL(request.url ?? "/", "http://localhost");
      const method = request.method ?? "GET";
      const body = text === "" ? null : parse(text);
      const { authorization } = request.headers;
      const received = { method, path: url.pathname, authorization, body };
      fake.requests.push(received);
      fake.onRequest(received);
      const reply = (status: number, value: unknown) =>
        response.writeHead(status, { "content-type": "application/json" }).end(print(value));
      if (fake.failWith !== null) return void reply(fake.failWith, { error: "Unavailable" });
      if (fake.token !== null && authorization !== `Bearer ${fake.token}`) {
        return void reply(401, errors.unauthorized.body);
      }
      const launch = method === "POST" ? fake.nextLaunch : "answer";
      if (method === "POST") fake.nextLaunch = "answer";
      if (launch === "lose-request") return void request.socket.destroy();
      const [status, value] = fake.answer(method, url, body);
      if (launch === "lose-answer") return void request.socket.destroy();
      reply(status, value);
    });
  });
  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(port, host, () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );
  return Object.assign(fake, {
    url: `http://${host.includes(":") ? `[${host}]` : host}:${(server.address() as NodeNet.AddressInfo).port}`,
  });
});
