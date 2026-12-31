import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type {
  OpenKrittFinding,
  OpenKrittHealth,
  OpenKrittLaunchPolicy,
  OpenKrittScanConfiguration,
  OpenKrittSettings,
  OpenKrittSource,
} from "@notcodex/contracts/integrations/openKritt";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as IntegrationSecrets from "../IntegrationSecrets.ts";
import { type OpenKrittFindingSource, toOpenKrittFinding } from "./findings.ts";
import { OpenKrittHttpClientError, requestOpenKritt } from "./httpClient.ts";
import * as OpenKrittStore from "./OpenKrittStore.ts";
import {
  classifyLaunchResponse,
  controlStatus,
  isControlAllowed,
  type LaunchAnswer,
  launchRequestBody,
  requestMarker,
  type ScanControl,
} from "./request.ts";
import {
  decodeOpenKrittCatalog,
  decodeOpenKrittFindings,
  decodeOpenKrittHealth,
  decodeOpenKrittScan,
  decodeOpenKrittScanList,
  type OpenKrittDecodedCatalog,
  type OpenKrittDecodedScan,
} from "./schemas.ts";

const MARKER_PAGE_SIZE = 100;
const MARKER_PAGES = 5;
export const TOKEN_SECRET = "token";

export interface OpenKrittConnection {
  readonly settings: OpenKrittSettings;
  readonly token: string | null;
}

/** Ids begin again when someone deletes the data of Open Kritt. Our request id tells scans apart. */
interface ScanRef {
  readonly scanId: string;
  readonly requestId: string;
}

interface Contact {
  readonly health: OpenKrittHealth;
  readonly problem: string | null;
  readonly lastContactAt: string | null;
}

const isHttpError = (cause: unknown): cause is OpenKrittHttpClientError =>
  cause instanceof OpenKrittHttpClientError;
const isRequestError = Schema.is(IntegrationRequestError);

/** Fixed texts, because an answer or an address can hold a credential. */
const connectionFailed = (cause: unknown): IntegrationRequestError => {
  const reason = (() => {
    switch (isHttpError(cause) ? cause.code : undefined) {
      case "unauthorized":
        return "Open Kritt refused the access token.";
      case "timeout":
        return "Open Kritt did not answer in time.";
      case "resolution-error":
      case "invalid-url":
        return "The Open Kritt address was not found, or it is a private address that is not in the list of allowed addresses.";
      case "unsafe-redirect":
        return "Open Kritt sent the request to another address. This is not allowed.";
      case "unexpected-content-type":
      case "malformed-response":
      case "response-too-large":
        return "Open Kritt sent an answer that this server cannot read.";
      default:
        return "Could not connect to Open Kritt.";
    }
  })();
  return new IntegrationRequestError({ code: "connection-failed", reason, cause });
};
const invalidAnswer = (what: string) => (cause: unknown) =>
  new IntegrationRequestError({
    code: "connection-failed",
    reason: `Open Kritt sent ${what} that this server cannot read. It works with Open Kritt 1.2.0.`,
    cause,
  });

const healthOf = (error: IntegrationRequestError): OpenKrittHealth => {
  if (!isHttpError(error.cause)) return "protocol-error";
  switch (error.cause.code) {
    case "unauthorized":
      return "unauthorized";
    case "unexpected-content-type":
    case "malformed-response":
    case "response-too-large":
      return "protocol-error";
    default:
      return "unreachable";
  }
};

const decodeAnswerFor = (scanId: string, body: unknown): OpenKrittDecodedScan => {
  const scan = decodeOpenKrittScan(body);
  if (scan.id !== scanId) throw new Error("Open Kritt answered with another scan.");
  return scan;
};

/** The request never reached Open Kritt, or it was refused before Open Kritt read it. */
const NOT_SENT: ReadonlySet<unknown> = new Set([
  "invalid-url",
  "resolution-error",
  "request-too-large",
  "unauthorized",
]);

/**
 * The HTTP API of Open Kritt 1.2.0. It keeps the state of the connection, and no scans. Each call
 * takes the connection, so that one operation never mixes two servers.
 */
export class OpenKrittClient extends Context.Service<
  OpenKrittClient,
  {
    readonly contact: Effect.Effect<Contact>;
    readonly resetContact: Effect.Effect<void>;
    /** Fails when Open Kritt is off or has no address. */
    readonly connection: Effect.Effect<OpenKrittConnection, IntegrationRequestError>;
    readonly checkHealth: (
      connection: OpenKrittConnection,
    ) => Effect.Effect<void, IntegrationRequestError>;
    readonly catalog: (
      connection: OpenKrittConnection,
    ) => Effect.Effect<OpenKrittDecodedCatalog, IntegrationRequestError>;
    /** Fails only when the request was never sent. A lost answer is `unknown`. */
    readonly launch: (
      connection: OpenKrittConnection,
      input: {
        readonly requestId: string;
        readonly source: OpenKrittSource;
        readonly configuration: OpenKrittScanConfiguration;
        readonly rankerContent: string;
        readonly policy: OpenKrittLaunchPolicy | undefined;
      },
    ) => Effect.Effect<LaunchAnswer, IntegrationRequestError>;
    /** Looks for the scan of a request in the newest scans. */
    readonly findLaunched: (
      connection: OpenKrittConnection,
      requestId: string,
    ) => Effect.Effect<
      { readonly scan: OpenKrittDecodedScan | null; readonly searchedAll: boolean },
      IntegrationRequestError
    >;
    /** Null when Open Kritt does not have the scan, or has another one with its id. */
    readonly scan: (
      connection: OpenKrittConnection,
      scan: ScanRef,
    ) => Effect.Effect<OpenKrittDecodedScan | null, IntegrationRequestError>;
    readonly control: (
      connection: OpenKrittConnection,
      scan: ScanRef,
      action: ScanControl,
    ) => Effect.Effect<OpenKrittDecodedScan, IntegrationRequestError>;
    readonly findings: (
      connection: OpenKrittConnection,
      scanId: string,
      source: OpenKrittFindingSource,
    ) => Effect.Effect<ReadonlyArray<OpenKrittFinding>, IntegrationRequestError>;
  }
>()("notcodex/integrations/openKritt/OpenKrittClient") {}

const make = Effect.gen(function* () {
  const store = yield* OpenKrittStore.OpenKrittStore;
  const secrets = yield* IntegrationSecrets.IntegrationSecrets;
  const contact = yield* Ref.make<Contact>({
    health: "connecting",
    problem: null,
    lastContactAt: null,
  });
  const setProblem = (error: IntegrationRequestError) =>
    Ref.update(contact, (current) => ({
      ...current,
      health: healthOf(error),
      problem: error.reason,
    }));

  const request = (
    { settings, token }: OpenKrittConnection,
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
  ) =>
    Effect.tryPromise({
      try: (signal) =>
        requestOpenKritt({
          serverUrl: settings.serverUrl,
          allowedPrivateAddresses: settings.allowedPrivateAddresses,
          token: settings.authMode === "bearer" ? token : null,
          method,
          path,
          ...(body === undefined ? {} : { body }),
          expectedContentType: "application/json",
          signal,
        }),
      catch: connectionFailed,
    });
  /** Reads an answer, and notes if the connection works. */
  const read = <A>(
    connection: OpenKrittConnection,
    path: string,
    what: string,
    decode: (body: unknown) => A,
  ) =>
    request(connection, "GET", path).pipe(
      Effect.flatMap(({ status, body }) =>
        status === 200
          ? Effect.try({ try: () => decode(body), catch: invalidAnswer(what) })
          : Effect.fail(
              invalidAnswer(what)(
                new OpenKrittHttpClientError("unexpected-status", `Status ${status}`, status),
              ),
            ),
      ),
      noted,
    );
  const noted = <A>(effect: Effect.Effect<A, IntegrationRequestError>) =>
    effect.pipe(
      Effect.tap(() =>
        DateTime.now.pipe(
          Effect.flatMap((now) =>
            Ref.set(contact, {
              health: "healthy",
              problem: null,
              lastContactAt: DateTime.formatIso(now),
            }),
          ),
        ),
      ),
      Effect.tapError(setProblem),
    );

  const scan = Effect.fn("OpenKrittClient.scan")(function* (
    connection: OpenKrittConnection,
    { scanId, requestId }: ScanRef,
  ) {
    return yield* request(connection, "GET", `/api/scans/${encodeURIComponent(scanId)}`).pipe(
      Effect.flatMap(({ status, body }) =>
        status === 404
          ? Effect.succeed(null)
          : Effect.try({
              try: () => {
                if (status !== 200) throw new Error(`Status ${status}`);
                const found = decodeAnswerFor(scanId, body);
                return requestMarker(found.configuration) === requestId ? found : null;
              },
              catch: invalidAnswer("a scan"),
            }),
      ),
      noted,
    );
  });

  return OpenKrittClient.of({
    contact: Ref.get(contact),
    resetContact: Ref.set(contact, { health: "connecting", problem: null, lastContactAt: null }),
    connection: Effect.gen(function* () {
      const settings = yield* store.settings;
      if (!settings.enabled || settings.serverUrl === "") {
        return yield* new IntegrationRequestError({
          code: "invalid-config",
          reason: "Open Kritt is off. Turn it on in Settings, under Integrations.",
        });
      }
      const token = yield* secrets.get("open-kritt", TOKEN_SECRET);
      return { settings, token: Option.getOrNull(token) };
    }).pipe(
      Effect.mapError((cause) =>
        isRequestError(cause)
          ? cause
          : new IntegrationRequestError({
              code: "execution-failed",
              reason: cause.message,
              cause,
            }),
      ),
    ),
    checkHealth: Effect.fn("OpenKrittClient.checkHealth")((connection) =>
      read(connection, "/api/health", "an answer", decodeOpenKrittHealth).pipe(Effect.asVoid),
    ),
    catalog: Effect.fn("OpenKrittClient.catalog")(function* (connection) {
      const get = (path: string) => read(connection, path, "a list", (body) => body);
      const parts = yield* Effect.all(
        {
          workflows: get("/api/workflows"),
          postScripts: get("/api/post-scripts"),
          agentSkills: get("/api/agent-skills"),
          severityRankers: get("/api/severity-rankers"),
          modelProviders: get("/api/model-providers"),
          modelCatalog: get("/api/model-catalog"),
        },
        { concurrency: 3 },
      );
      return yield* Effect.try({
        try: () => decodeOpenKrittCatalog(parts),
        catch: invalidAnswer("a list"),
      });
    }),
    launch: Effect.fn("OpenKrittClient.launch")(function* (connection, input) {
      const body = yield* Effect.try({
        try: () => launchRequestBody(input),
        catch: (cause) =>
          new IntegrationRequestError({
            code: "invalid-config",
            reason: "This scan has settings that Open Kritt does not accept.",
            cause,
          }),
      });
      const answer = yield* request(connection, "POST", "/api/scans", body).pipe(
        Effect.tapError(setProblem),
        Effect.catchIf(
          (error) => !isHttpError(error.cause) || !NOT_SENT.has(error.cause.code),
          () => Effect.succeed(null),
        ),
      );
      if (answer === null) return { resolution: "unknown" };
      // An answer that cannot be read does not say if a scan was started.
      return yield* Effect.try({
        try: () => classifyLaunchResponse(answer.status, answer.body),
        catch: invalidAnswer("an answer"),
      }).pipe(
        Effect.tapError(setProblem),
        Effect.orElseSucceed((): LaunchAnswer => ({ resolution: "unknown" })),
      );
    }),
    findLaunched: Effect.fn("OpenKrittClient.findLaunched")(function* (connection, requestId) {
      for (let page = 1; page <= MARKER_PAGES; page += 1) {
        const list = yield* read(
          connection,
          `/api/scans?page=${page}&pageSize=${MARKER_PAGE_SIZE}`,
          "a list of scans",
          decodeOpenKrittScanList,
        );
        const found = list.items.find((item) => requestMarker(item.configuration) === requestId);
        if (found !== undefined) return { scan: found, searchedAll: true };
        const last =
          list.totalPages === null ? list.items.length < MARKER_PAGE_SIZE : page >= list.totalPages;
        if (last) return { scan: null, searchedAll: true };
      }
      return { scan: null, searchedAll: false };
    }),
    scan,
    control: Effect.fn("OpenKrittClient.control")(function* (connection, ref, action) {
      const { scanId } = ref;
      const current = yield* scan(connection, ref);
      if (current === null) {
        return yield* new IntegrationRequestError({
          code: "not-found",
          reason: "Open Kritt does not have this scan any more.",
        });
      }
      // Open Kritt answers a change that it does not allow with an internal error.
      if (!isControlAllowed(action, current.status)) return current;
      const { status, body } = yield* request(
        connection,
        "PATCH",
        `/api/scans/${encodeURIComponent(scanId)}`,
        { status: controlStatus(action) },
      ).pipe(Effect.tapError(setProblem));
      return yield* Effect.try({
        try: () => {
          if (status !== 200) throw new Error(`Status ${status}`);
          return decodeAnswerFor(scanId, body);
        },
        catch: (cause) =>
          new IntegrationRequestError({
            code: "connection-failed",
            reason: "Open Kritt did not change the scan.",
            cause,
          }),
      });
    }),
    findings: Effect.fn("OpenKrittClient.findings")((connection, scanId, source) =>
      read(
        connection,
        `/api/scans/${encodeURIComponent(scanId)}/vulnerabilities?includeDuplicates=1`,
        "findings",
        (body) => {
          const { items } = decodeOpenKrittFindings(body);
          if (items.some((item) => item.scanId !== scanId)) {
            throw new Error("A finding belongs to another scan.");
          }
          return items.map((item) => toOpenKrittFinding(item, source));
        },
      ),
    ),
  });
});

export const layer = Layer.effect(OpenKrittClient, make);
