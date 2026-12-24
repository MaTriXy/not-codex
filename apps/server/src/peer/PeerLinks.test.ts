import { EventId, RunId, ThreadId } from "@notcodex/contracts";
import { peerTaskReply, type TaskResult } from "./TaskProtocol.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { PairingGrantStore, layer as grants } from "../auth/PairingGrantStore.ts";
import { layerTest } from "../config.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { peerOrigin } from "./PeerMcpClient.ts";
import { clientAdmin, linkRedirect, linkSoftware, makePeerAuth, peerCrypto } from "./PeerAuth.ts";

it("keeps linked questions compatible with parents that reject question IDs", () => {
  const task: TaskResult = {
    taskId: "remote-task",
    childThreadId: ThreadId.make("peer-task-example"),
    runId: RunId.make("run"),
    status: "running",
    workState: "needs_input",
    pendingQuestionRequestIds: [EventId.make("question")],
  };
  expect(peerTaskReply(task, true)).toEqual(task);
  const legacy = peerTaskReply(task, false);
  expect(legacy.workState).toBe("needs_input");
  expect(legacy).not.toHaveProperty("pendingQuestionRequestIds");
});

it("accepts base addresses only and restricts cleartext to loopback and Tailscale", () => {
  for (const value of [
    "https://peer.example",
    "http://localhost:4444",
    "http://127.0.0.1:4022",
    "http://[::1]:4000",
    "http://peer.example.ts.net",
    "http://[fd7a:115c:a1e0::1]",
  ])
    expect(peerOrigin(value + "/")).toBe(value);
  for (const value of [
    "http://peer.example",
    "http://127.0.0.1.example",
    "http://example.ts.net.other",
    "http://100.64.0.1",
    "http://[fd7a:115c:a1e1::1]",
    "https://user@peer.example",
    "https://example.net/other",
    "https://example.net/#secret",
    "https://example.net/?key=value",
    "file:///",
    "invalid",
  ])
    expect(peerOrigin(value)).toBeUndefined();
});

const services = grants.pipe(
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provide(layerTest(process.cwd(), { prefix: "notcodex-link-auth-" })),
  Layer.provideMerge(NodeServices.layer),
);
it.effect("limits peer sign-in to a single code, resource, access level and lifetime", () =>
  Effect.gen(function* () {
    const pairing = yield* PairingGrantStore;
    const { random, digest } = yield* peerCrypto;
    const auth = yield* makePeerAuth;
    const admin = yield* clientAdmin;
    const authorize = Effect.fn("test.authorize")(function* (access: "read-only" | "full-access") {
      const { client_id } = yield* auth.register({
        client_name: "A",
        software_id: linkSoftware,
        redirect_uris: [linkRedirect],
      });
      const code_verifier = yield* random;
      const client = {
        client_id,
        redirect_uri: linkRedirect as typeof linkRedirect,
        resource: "https://peer.example/mcp",
      };
      const token = yield* pairing.issueOneTimeToken({ scopes: ["orchestration:read"] });
      const approval = yield* auth.decide({
        authorization: {
          ...client,
          response_type: "code",
          code_challenge: yield* digest(code_verifier),
          code_challenge_method: "S256",
          state: "opaque",
        },
        decision: { _tag: "pairing-code", code: token.credential, access },
      });
      const code = new URL(approval.redirectTo).searchParams.get("code")!;
      return { ...client, code, code_verifier, grant_type: "authorization_code" as const };
    });
    expect(yield* Effect.isFailure(authorize("full-access"))).toBe(true);
    const wrong = yield* authorize("read-only");
    expect(yield* Effect.isFailure(auth.exchange({ ...wrong, code_verifier: yield* random }))).toBe(
      true,
    );
    expect(yield* Effect.isFailure(auth.exchange(wrong))).toBe(true);
    const other = yield* authorize("read-only");
    expect(
      yield* Effect.isFailure(auth.exchange({ ...other, resource: "https://other.example/mcp" })),
    ).toBe(true);
    const old = yield* authorize("read-only");
    yield* TestClock.adjust("61 seconds");
    expect(yield* Effect.isFailure(auth.exchange(old))).toBe(true);
    const code = yield* authorize("read-only");
    const { access_token } = yield* auth.exchange(code);
    expect(yield* Effect.isFailure(auth.exchange(code))).toBe(true);
    expect((yield* auth.authenticate(access_token)).access).toBe("read-only");
    const [client] = yield* admin.list;
    expect(client).not.toHaveProperty("token_hash");
    expect(yield* admin.revoke(client!.id)).toBe(true);
    expect(yield* Effect.isFailure(auth.authenticate(access_token))).toBe(true);
    const expiring = yield* auth.exchange(yield* authorize("read-only"));
    yield* TestClock.adjust("31 days");
    expect(yield* Effect.isFailure(auth.authenticate(expiring.access_token))).toBe(true);
  }).pipe(Effect.provide(services)),
);
