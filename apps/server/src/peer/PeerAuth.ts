import {
  type ProjectId,
  type RuntimeMode,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  PeerAccess,
  TrimmedNonEmptyString,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { PairingGrantStore } from "../auth/PairingGrantStore.ts";

export const linkRedirect = "http://127.0.0.1/notcodex-peer-link";
export const linkSoftware = "notcodex-peer-link";
const tokenPrefix = "ncp_";
export const isPeerToken = (token: string) =>
  token.length === tokenPrefix.length + 43 && token.startsWith(tokenPrefix);
const isAccess = Schema.is(PeerAccess);
const limited = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const pkce = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));
export const Registration = Schema.Struct({
  client_name: limited,
  redirect_uris: Schema.Tuple([Schema.Literal(linkRedirect)]),
  software_id: Schema.Literal(linkSoftware),
});
const client = Schema.Struct({
  client_id: limited,
  redirect_uri: Schema.Literal(linkRedirect),
  resource: limited,
});
export const Decision = Schema.Struct({
  authorization: Schema.Struct({
    ...client.fields,
    response_type: Schema.Literal("code"),
    code_challenge: pkce,
    code_challenge_method: Schema.Literal("S256"),
    state: limited,
  }),
  decision: Schema.TaggedStruct("pairing-code", { code: limited, access: PeerAccess }),
});
export const Exchange = Schema.Struct({
  ...client.fields,
  grant_type: Schema.Literal("authorization_code"),
  code: limited,
  code_verifier: pkce,
});
export const Revoke = Schema.Struct({ token: limited });
export const peerCrypto = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  return {
    random: crypto.randomBytes(32).pipe(Effect.map(Encoding.encodeBase64Url), Effect.orDie),
    digest: (value: string) =>
      crypto
        .digest("SHA-256", new TextEncoder().encode(value))
        .pipe(Effect.map(Encoding.encodeBase64Url), Effect.orDie),
  };
});
export class PeerDenied extends Schema.TaggedErrorClass<PeerDenied>()("PeerDenied", {}) {}
const denied = () => new PeerDenied({});
export const clientAdmin = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    list: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const rows = yield* sql<{
        historyEnabled: number | null;
        id: string;
        name: string;
        access: PeerAccess;
        taskProjectId: ProjectId | null;
        taskAccess: RuntimeMode | null;
        issuedAt: number;
        expiresAt: number;
      }>`SELECT c.id,c.name,c.access,c.issued_at AS issuedAt,c.expires_at AS expiresAt,
      g.share_history AS historyEnabled,g.project_id AS taskProjectId,g.runtime_mode AS taskAccess FROM peer_clients c
      LEFT JOIN peer_task_grants g ON g.client_id=c.id WHERE c.expires_at>${now} ORDER BY c.name,c.id`;
      return rows.map((row) => ({ ...row, historyEnabled: row.historyEnabled === 1 }));
    }),
    revoke: (id: string) =>
      sql`DELETE FROM peer_clients WHERE id=${id} RETURNING id`.pipe(
        Effect.map((rows) => rows.length === 1),
      ),
  };
});

// Only the browser-free pairing-code flow is available to linked machines.
// Both intermediate grants expire quickly, are single use and never survive a restart.
export const makePeerAuth = Effect.gen(function* () {
  const grants = yield* PairingGrantStore;
  const sql = yield* SqlClient.SqlClient;
  const { random, digest } = yield* peerCrypto;
  const pending = new Map<string, { name: string; until: number }>();
  const codes = new Map<
    string,
    {
      name: string;
      client: string;
      challenge: string;
      resource: string;
      access: PeerAccess;
      until: number;
    }
  >();
  const reserve = (map: Map<string, { until: number }>, now: number) => {
    for (const [key, value] of map) if (value.until <= now) map.delete(key);
    return map.size < 512;
  };
  const register = Effect.fn("PeerAuth.register")(function* (input: typeof Registration.Type) {
    const id = yield* random;
    const now = yield* Clock.currentTimeMillis;
    if (!reserve(pending, now)) return yield* denied();
    pending.set(id, { name: input.client_name, until: now + 120000 });
    return {
      client_id: id,
      client_name: input.client_name,
      redirect_uris: input.redirect_uris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  });
  const decide = Effect.fn("PeerAuth.decide")(function* ({
    authorization: a,
    decision,
  }: typeof Decision.Type) {
    const now = yield* Clock.currentTimeMillis;
    const registration = pending.get(a.client_id);
    pending.delete(a.client_id);
    if (!registration || registration.until <= now || !reserve(codes, now)) return yield* denied();
    const grant = yield* grants
      .consume(decision.code, { oneTimeOnly: true })
      .pipe(Effect.mapError(denied));
    if (
      grant.method !== "one-time-token" ||
      !grant.scopes.includes(AuthOrchestrationReadScope) ||
      (decision.access !== "read-only" && !grant.scopes.includes(AuthOrchestrationOperateScope))
    )
      return yield* denied();
    const code = yield* random;
    codes.set(code, {
      name: registration.name,
      client: a.client_id,
      challenge: a.code_challenge,
      resource: a.resource,
      access: decision.access,
      until: now + 60000,
    });
    const url = new URL(linkRedirect);
    url.searchParams.set("code", code);
    url.searchParams.set("state", a.state);
    return { redirectTo: url.href };
  });
  const exchange = Effect.fn("PeerAuth.exchange")(function* (input: typeof Exchange.Type) {
    const now = yield* Clock.currentTimeMillis;
    const authorization = codes.get(input.code);
    codes.delete(input.code);
    if (
      !authorization ||
      authorization.until <= now ||
      authorization.client !== input.client_id ||
      authorization.resource !== input.resource ||
      authorization.challenge !== (yield* digest(input.code_verifier))
    )
      return yield* denied();
    const token = tokenPrefix + (yield* random);
    const id = yield* random;
    const hash = yield* digest(token);
    const ttl = 30 * 24 * 60 * 60;
    yield* sql`DELETE FROM peer_clients WHERE expires_at<=${now}`;
    yield* sql`INSERT INTO peer_clients (id,name,token_hash,access,issued_at,expires_at)
      VALUES(${id},${authorization.name},${hash},${authorization.access},${now},${now + ttl * 1000})`;
    return {
      access_token: token,
      token_type: "Bearer",
      expires_in: ttl,
      scope: authorization.access,
    };
  });
  const authenticate = Effect.fn("PeerAuth.authenticate")(function* (token: string) {
    if (!isPeerToken(token)) return yield* denied();
    const now = yield* Clock.currentTimeMillis;
    const [row] = yield* sql<{
      id: string;
      name: string;
      access: PeerAccess;
    }>`SELECT id,name,access FROM peer_clients
      WHERE token_hash=${yield* digest(token)} AND expires_at>${now}`;
    if (!row || !isAccess(row.access)) return yield* denied();
    return row;
  });
  const revoke = Effect.fn("PeerAuth.revoke")(function* (token: string) {
    yield* sql`DELETE FROM peer_clients WHERE token_hash=${yield* digest(token)}`;
  });
  return { register, decide, exchange, revoke, authenticate };
});

export class PeerAuth extends Context.Service<PeerAuth, Effect.Success<typeof makePeerAuth>>()(
  "notcodex/peer/PeerAuth",
) {}
export const layer = Layer.effect(PeerAuth, makePeerAuth);
