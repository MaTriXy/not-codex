import { outputOwner, unavailable } from "./TaskOutput.ts";
import * as Stream from "effect/Stream";
import type { PeerQuestion, PeerTaskOperation } from "./TaskProtocol.ts";
import {
  type LinkedTaskOutputInput,
  type LinkedTaskOutputEvent,
  PeerAccess,
  PeerLink,
  PeerLinkError,
  type PeerLinkSummary,
  type PeerLinkCreateInput,
  type EnvironmentId,
} from "@notcodex/contracts";
import { getSomes } from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { CapabilityInput } from "../orchestration-v2/DelegationCatalog.ts";
import { makePeerClient, failure, peerOrigin } from "./PeerMcpClient.ts";

const isLinkError = Schema.is(PeerLinkError);
const storage = () => failure("storage", "Could not read or save the environment link.");
const unknown = () => failure("unknown_link", "No link to that environment.");
const expired = () => failure("expired", "The link expired. Pair the environment again.");
const mismatch = () => failure("incompatible", "The address belongs to another environment.");
const Address = Schema.String.check(Schema.makeFilter((value) => peerOrigin(value) === value));
const Row = Schema.Struct({
  environmentId: PeerLink.fields.environmentId,
  label: PeerLink.fields.label,
  access: PeerAccess,
  urls: Schema.fromJsonString(Schema.NonEmptyArray(Address)),
  secret: Schema.String.check(Schema.isPattern(/^peer-[a-f0-9-]{36}$/)),
  linkedAt: Schema.DateTimeUtcFromMillis,
  expiresAt: Schema.DateTimeUtcFromMillis,
  lastReachedAt: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  lastError: Schema.NullOr(Schema.String),
});
type Row = typeof Row.Type;
const decode = Schema.decodeUnknownEffect(Row);
const encodeUrls = Schema.encodeEffect(Row.fields.urls);
const publicLink = ({ secret: _, ...link }: Row): PeerLink => link;
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore;
  const environment = yield* ServerEnvironment;
  const crypto = yield* Crypto.Crypto;
  const client = yield* makePeerClient;
  const columns = sql`environment_id AS environmentId,label,access,urls_json AS urls,secret_name AS secret,linked_at AS linkedAt,expires_at AS expiresAt,last_reached_at AS lastReachedAt,last_error AS lastError`;
  const get = Effect.fn("PeerLinks.get")(function* (id: EnvironmentId) {
    const [row] = yield* sql`SELECT ${columns} FROM peer_links WHERE environment_id=${id}`.pipe(
      Effect.mapError(storage),
    );
    return row ? yield* decode(row).pipe(Effect.mapError(storage)) : undefined;
  });
  const tokenFor = Effect.fn("PeerLinks.tokenFor")(function* (row: Row) {
    const value = yield* secrets.get(row.secret).pipe(Effect.mapError(storage));
    if (Option.isNone(value)) return yield* expired();
    return Redacted.make(new TextDecoder().decode(value.value));
  });
  // Only probe with public metadata. Never forward a token to a new address
  // unless it still identifies the environment selected at pairing time.
  const resolve = (row: Row) =>
    Effect.raceAll(
      row.urls.map((origin) =>
        client
          .probe(origin)
          .pipe(
            Effect.flatMap((d) =>
              d.environmentId === row.environmentId
                ? Effect.succeed({ origin, label: d.label })
                : Effect.fail(mismatch()),
            ),
          ),
      ),
    );
  const retire = Effect.fn("PeerLinks.retire")(function* (row: Row) {
    const token = yield* tokenFor(row).pipe(Effect.option);
    yield* secrets.remove(row.secret).pipe(Effect.mapError(storage));
    if (Option.isNone(token)) return false;
    return yield* resolve(row).pipe(
      Effect.flatMap(({ origin }) => client.revoke(origin, token.value)),
      Effect.isSuccess,
    );
  });
  const unlink = Effect.fn("PeerLinks.unlink")(function* (id: EnvironmentId) {
    const [old] =
      yield* sql`DELETE FROM peer_links WHERE environment_id=${id} RETURNING ${columns}`.pipe(
        Effect.mapError(storage),
      );
    if (!old) return { removed: false, endedThere: false };
    const row = yield* decode(old).pipe(Effect.mapError(storage));
    return { removed: true, endedThere: yield* retire(row) };
  });
  const link = Effect.fn("PeerLinks.link")(function* (input: PeerLinkCreateInput) {
    const local = yield* environment.getDescriptor;
    const origins = new Set<string>();
    for (const value of [input.url, ...(input.alternateUrls ?? [])]) {
      const origin = peerOrigin(value);
      if (!origin)
        return yield* failure(
          "unreachable",
          "Use a base HTTPS URL, a loopback address or a Tailscale address.",
        );
      origins.add(origin);
    }
    const addresses = yield* Effect.forEach(
      [...origins],
      (origin) =>
        client.probe(origin).pipe(
          Effect.map((descriptor) => ({ origin, descriptor })),
          Effect.option,
        ),
      { concurrency: 4 },
    );
    const first = addresses[0];
    const id =
      input.expectedEnvironmentId ??
      (first && Option.isSome(first) ? first.value.descriptor.environmentId : undefined);
    if (!id)
      return yield* failure(
        "unreachable",
        "The primary address did not identify a compatible Not Codex server.",
      );
    if (id === local.environmentId)
      return yield* failure("self", "An environment cannot link to itself.");
    const matches = getSomes(addresses).filter((entry) => entry.descriptor.environmentId === id);
    const primary = matches[0];
    if (!primary) return yield* mismatch();
    const urls: [string, ...string[]] = [
      primary.origin,
      ...matches.slice(1).map((entry) => entry.origin),
    ];
    const encoded = yield* encodeUrls(urls).pipe(Effect.mapError(storage));
    const secret = "peer-" + (yield* crypto.randomUUIDv4.pipe(Effect.mapError(storage)));
    const now = yield* Clock.currentTimeMillis;
    const { label } = primary.descriptor;
    const issued = yield* client.pair(primary.origin, input, local.label);
    const expires = now + issued.expires_in * 1000;
    // Every replacement has its own secret. Commit the pointer before
    // retiring the old grant, including when two processes link at once.
    const previous = yield* Effect.gen(function* () {
      yield* secrets
        .create(secret, new TextEncoder().encode(Redacted.value(issued.access_token)))
        .pipe(Effect.mapError(storage));
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const old = yield* get(id);
            yield* sql`INSERT INTO peer_links(environment_id,label,urls_json,access,secret_name,linked_at,expires_at,last_reached_at)
          VALUES (${id},${label},${encoded},${input.access},${secret},${now},${expires},${now})
          ON CONFLICT(environment_id) DO UPDATE SET label=excluded.label,urls_json=excluded.urls_json,
            access=excluded.access,secret_name=excluded.secret_name,linked_at=excluded.linked_at,expires_at=excluded.expires_at,
            last_reached_at=excluded.last_reached_at,last_error=NULL`;
            return old;
          }),
        )
        .pipe(
          Effect.mapError(storage),
          Effect.onError(() => secrets.remove(secret).pipe(Effect.ignore)),
        );
    }).pipe(
      Effect.uninterruptible,
      Effect.onError(() => client.revoke(primary.origin, issued.access_token).pipe(Effect.ignore)),
    );
    if (previous) yield* retire(previous);
    return {
      environmentId: id,
      label,
      urls,
      access: input.access,
      linkedAt: DateTime.makeUnsafe(now),
      expiresAt: DateTime.makeUnsafe(expires),
      lastReachedAt: DateTime.makeUnsafe(now),
      lastError: null,
    } satisfies PeerLink;
  });
  const contact = <A>(
    row: Row,
    call: (url: string, token: Redacted.Redacted<string>) => Effect.Effect<A, PeerLinkError>,
  ) =>
    Effect.gen(function* () {
      if (row.expiresAt.epochMilliseconds <= (yield* Clock.currentTimeMillis))
        return yield* expired();
      const { origin, label } = yield* resolve(row);
      const result = yield* call(origin, yield* tokenFor(row));
      const now = yield* Clock.currentTimeMillis;
      const updated =
        yield* sql`UPDATE peer_links SET label=${label},last_reached_at=${now},last_error=NULL
      WHERE secret_name=${row.secret} RETURNING environment_id`.pipe(Effect.mapError(storage));
      if (!updated.length) return yield* unknown();
      return { result, label, lastReachedAt: DateTime.makeUnsafe(now) };
    }).pipe(
      Effect.tapError((e) =>
        sql`UPDATE peer_links SET last_error=${e.message} WHERE secret_name=${row.secret}`.pipe(
          Effect.ignore,
        ),
      ),
    );
  const inspect = Effect.fn("PeerLinks.inspect")(function* (
    id: EnvironmentId,
    input: typeof CapabilityInput.Type = {},
  ) {
    const row = yield* get(id);
    if (!row) return yield* unknown();
    const { result } = yield* contact(row, (origin, token) => client.inspect(origin, token, input));
    if (result.environmentId !== id || result.access !== row.access) return yield* mismatch();
    return result;
  });
  const names = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return yield* sql<{
      environmentId: EnvironmentId;
      label: string;
    }>`SELECT environment_id AS environmentId,label FROM peer_links WHERE expires_at>${now} ORDER BY label,environment_id`.pipe(
      Effect.mapError(storage),
    );
  });
  const list = Effect.gen(function* () {
    const rows = yield* sql`SELECT ${columns} FROM peer_links ORDER BY label,environment_id`.pipe(
      Effect.mapError(storage),
    );
    return yield* Effect.forEach(
      rows,
      (raw) =>
        Effect.gen(function* () {
          const row = yield* decode(raw).pipe(Effect.mapError(storage));
          return yield* contact(row, client.open).pipe(
            Effect.timeout("3 seconds"),
            Effect.match({
              onFailure: (error): PeerLinkSummary => ({
                ...publicLink(row),
                lastError: error.message,
                status:
                  isLinkError(error) && error.reason === "expired" ? "expired" : "unreachable",
              }),
              onSuccess: ({ label, lastReachedAt }): PeerLinkSummary => ({
                ...publicLink(row),
                label,
                lastReachedAt,
                lastError: null,
                status: "reachable",
              }),
            }),
          );
        }),
      { concurrency: 4 },
    );
  });
  const writable = Effect.fn("PeerLinks.writable")(function* (
    id: EnvironmentId,
    secretName: string,
  ) {
    const row = yield* get(id);
    if (!row || row.secret !== secretName) return yield* unknown();
    if (row.access === "read-only")
      return yield* failure("disabled", "The environment link is read-only.");
    return row;
  });
  const task = Effect.fn("PeerLinks.task")(function* (
    id: EnvironmentId,
    secret: string,
    operation: PeerTaskOperation,
  ) {
    const row = yield* writable(id, secret);
    return (yield* contact(row, (origin, token) => client.task(origin, token, operation))).result;
  });
  const question = Effect.fn("PeerLinks.question")(function* (
    id: EnvironmentId,
    secret: string,
    input: PeerQuestion,
  ) {
    const row = yield* writable(id, secret);
    return (yield* contact(row, (origin, token) => client.question(origin, token, input))).result;
  });
  const openOutput = (input: LinkedTaskOutputInput, hash: string | undefined) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const owner = yield* outputOwner(sql, input);
        if (!owner) return yield* unknown();
        const link = yield* writable(input.environmentId, owner.secret);
        const { origin } = yield* resolve(link);
        const token = yield* tokenFor(link);
        return client
          .output(origin, token, {
            taskId: input.taskId,
            childThreadId: input.childThreadId,
            runId: owner.runId,
            ...(input.history ? { history: input.history } : {}),
            ...(hash ? { ifSnapshotMatches: hash } : {}),
          })
          .pipe(
            Stream.mapEffect((event) =>
              outputOwner(sql, input).pipe(
                Effect.map((current) =>
                  current?.secret === owner.secret && current.runId === owner.runId
                    ? event
                    : unavailable,
                ),
              ),
            ),
          );
      }),
    ).pipe(
      Stream.filter((event) => event !== null),
      Stream.takeUntil((event) => event.kind === "unavailable"),
    );
  // Clear displayed text as soon as the remote connection ends. Reopen
  // with a fresh receipt, grant and snapshot only for transport failures.
  const output = (input: LinkedTaskOutputInput): Stream.Stream<LinkedTaskOutputEvent> =>
    Stream.suspend(() => {
      let hash: string | undefined;
      const attempt = (count: number): Stream.Stream<LinkedTaskOutputEvent> =>
        openOutput(input, hash).pipe(
          Stream.map((event) => {
            if (
              event.kind === "history" ||
              event.kind === "history-current" ||
              event.kind === "history-append"
            ) {
              if (
                !input.history ||
                (event.kind === "history-current" && event.hash !== hash) ||
                (event.kind === "history-append" && event.previous !== hash)
              )
                return unavailable;
              hash = event.hash;
            }
            return event;
          }),
          Stream.takeUntil((event) => event.kind === "unavailable"),
          Stream.catch((error) => {
            if (!isLinkError(error) || error.reason !== "unreachable" || count >= 3)
              return Stream.make(unavailable);
            return Stream.make({ kind: "reconnecting" } as const).pipe(
              Stream.concat(Stream.fromEffect(Effect.sleep(1000 * 2 ** count)).pipe(Stream.drain)),
              Stream.concat(Stream.suspend(() => attempt(count + 1))),
            );
          }),
        );
      return attempt(0);
    });
  return { link, list, inspect, names, unlink, task, question, output };
});
export class PeerLinks extends Context.Service<PeerLinks, Effect.Success<typeof make>>()(
  "notcodex/peer/PeerLinks",
) {}
export const layer = Layer.effect(PeerLinks, make);
