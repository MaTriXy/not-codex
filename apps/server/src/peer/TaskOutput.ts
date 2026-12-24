import type {
  LinkedHistoryPage,
  LinkedTaskOutput,
  LinkedTaskOutputEvent,
  LinkedTaskOutputInput,
  RunId,
} from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/unstable/http";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { historyChange, historyPage } from "./ThreadHistory.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { peerCrypto, type PeerAuth } from "./PeerAuth.ts";
import { eligibleGrant } from "./TaskGrant.ts";
import { encodeOutputLine, PeerOutputRequest, peerOutputRoute } from "./TaskProtocol.ts";

// A normal grant covers only the assistant result. A history request checks
// its separate permission here and loads the owner's page in the same transaction.
export const readTaskOutput = Effect.fn("Peer.readTaskOutput")(function* (
  sql: SqlClient.SqlClient,
  clientId: string,
  input: PeerOutputRequest,
) {
  const now = yield* Clock.currentTimeMillis;
  const [row] = yield* sql<{
    status: LinkedTaskOutput["status"];
    text: string | null;
    history: number | null;
  }>`
    SELECT r.status, (SELECT g.share_history ${eligibleGrant(sql, now)}
      AND c.id=i.client_id AND c.access!='read-only' AND g.project_id=t.project_id) AS history, CASE WHEN ${input.history ? 1 : 0}=0 THEN (
      SELECT substr(m.text,1,16001) FROM projection_thread_messages m
      WHERE m.thread_id=r.thread_id AND m.turn_id=a.provider_turn_id AND m.role='assistant'
      ORDER BY m.created_at DESC,m.message_id DESC LIMIT 1
    ) END AS text
    FROM peer_received_tasks i
    JOIN orchestration_v2_projection_runs r ON r.run_id=i.run_id AND r.thread_id=i.thread_id
    JOIN projection_threads t ON t.thread_id=i.thread_id AND t.deleted_at IS NULL
    LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.thread_id=r.thread_id
      AND a.attempt_ordinal=(SELECT MAX(attempt_ordinal) FROM orchestration_v2_projection_run_attempts WHERE run_id=r.run_id)
    WHERE i.client_id=${clientId} AND i.task_id=${input.taskId} AND i.thread_id=${input.childThreadId}
      AND i.run_id=${input.runId} AND i.detached=0 AND i.live_owner_task IS NULL AND r.status!='rolled_back'`;
  if (!row || row.history === null || (input.history && !row.history)) return;
  const text = row.text ?? "";
  const points = text.length >= 16000 ? Array.from(text) : undefined;
  const truncated = !!points && points.length > 16000;
  return {
    kind: "snapshot",
    status: row.status,
    ...(row.history === 1 ? { historyEnabled: true } : {}),
    text: truncated ? points.slice(0, 16000).join("") : text,
    truncated,
  } satisfies LinkedTaskOutput;
});

// A link replacement invalidates every receipt issued under the previous secret.
export const outputOwner = Effect.fn("Peer.outputOwner")(function* (
  sql: SqlClient.SqlClient,
  input: LinkedTaskOutputInput,
) {
  const [row] = yield* sql<{ secret: string; runId: RunId }>`
    SELECT n.secret_name AS secret,json_extract(n.result_json,'$.runId') AS runId
    FROM peer_outgoing_tasks n
    JOIN peer_links l ON l.environment_id=n.environment_id AND l.secret_name=n.secret_name
      AND l.expires_at>${yield* Clock.currentTimeMillis} AND l.access!='read-only'
    JOIN orchestration_v2_projection_runs r ON r.run_id=n.parent_run_id AND r.thread_id=n.parent_thread_id
    JOIN projection_threads t ON t.thread_id=n.parent_thread_id AND t.deleted_at IS NULL
    WHERE n.task_id=${input.taskId} AND n.parent_thread_id=${input.threadId}
    AND n.environment_id=${input.environmentId} AND n.child_thread_id=${input.childThreadId}
    AND n.detached=0 AND r.status!='rolled_back'
    AND json_extract(n.result_json,'$.childThreadId')=n.child_thread_id
    AND json_extract(n.result_json,'$.liveOwnerTaskId') IS NULL`;
  return row?.runId ? row : undefined;
});

export const unavailable = { kind: "unavailable" } as const;
export function outputChange(
  previous: LinkedTaskOutput | undefined,
  next: LinkedTaskOutput | undefined,
): LinkedTaskOutputEvent | null {
  if (!next) return unavailable;
  if (!previous || !next.text.startsWith(previous.text)) return next;
  if (
    next.text === previous.text &&
    previous.status === next.status &&
    previous.historyEnabled === next.historyEnabled &&
    previous.truncated === next.truncated
  )
    return null;
  return {
    kind: "append",
    status: next.status,
    ...(next.historyEnabled ? { historyEnabled: true } : {}),
    truncated: next.truncated,
    offset: previous.text.length,
    text: next.text.slice(previous.text.length),
  };
}

const headers = { "cache-control": "no-store", "x-accel-buffering": "no" };
const deny = (status: number) => HttpServerResponse.empty({ status, headers });

export const taskOutputRoute = (auth: PeerAuth["Service"], sql: SqlClient.SqlClient) =>
  HttpRouter.add(
    "POST",
    peerOutputRoute,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.origin !== undefined) return deny(403);
      const header = request.headers.authorization;
      if (!header?.startsWith("Bearer ")) return deny(401);
      const session = yield* Effect.option(auth.authenticate(header.slice(7)));
      if (session._tag === "None" || session.value.access === "read-only") return deny(403);
      const parsed = yield* Effect.option(
        HttpServerRequest.schemaBodyJson(PeerOutputRequest).pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, FileSystem.Size(4096)),
        ),
      );
      if (parsed._tag === "None") return deny(400);
      const input = parsed.value;
      const engine = yield* OrchestrationEngineService;
      const read = readTaskOutput(sql, session.value.id, input).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (!(yield* read)) return deny(404);
      const query = yield* ProjectionSnapshotQuery;
      const { digest } = yield* peerCrypto;
      const encoder = new TextEncoder();
      const body = Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before the initial read. Coalesce fast deltas without
          // buffering their bodies. Heartbeats also recheck grants during silence.
          const events = yield* engine.subscribeDomainEvents;
          const pending = yield* Queue.dropping<void>(1);
          yield* events.pipe(
            Stream.runForEach((event) =>
              event.aggregateKind === "thread" && event.aggregateId === input.childThreadId
                ? Queue.offer(pending, undefined)
                : Effect.void,
            ),
            Effect.forkScoped,
          );
          let previous: LinkedTaskOutput | undefined;
          let page: LinkedHistoryPage | undefined;
          const cursor = input.history;
          // Read the grant and the owner's page in the same database transaction.
          const readPage =
            cursor &&
            sql
              .withTransaction(
                Effect.gen(function* () {
                  if (!(yield* read)?.historyEnabled) return;
                  const result = yield* query.getThreadDetailSnapshot(input.childThreadId, {
                    turnLimit: 5,
                    ...(cursor.beforeCursor ? { beforeCursor: cursor.beforeCursor } : {}),
                  });
                  return result._tag === "Some" ? result.value : undefined;
                }),
              )
              .pipe(
                // Release the database before assembling and hashing the page.
                Effect.flatMap((snapshot) =>
                  snapshot
                    ? historyPage(
                        snapshot.thread,
                        cursor,
                        snapshot.page?.beforeCursor ?? null,
                        digest,
                      )
                    : Effect.succeed(undefined),
                ),
                Effect.orElseSucceed(() => undefined),
              );
          const poll = Effect.gen(function* () {
            if (previous || page) {
              const change = yield* Queue.take(pending).pipe(Effect.timeoutOption("5 seconds"));
              if (change._tag === "Some") yield* Effect.sleep(page ? "250 millis" : "80 millis");
              else if (page) return (yield* read)?.historyEnabled ? null : unavailable;
            }
            if (readPage) {
              const next = yield* readPage;
              if (!next) return unavailable;
              const event = historyChange(page, next, input.ifSnapshotMatches);
              page = next;
              return event;
            }
            const next = yield* read;
            const event = outputChange(previous, next);
            previous = next;
            return event;
          });
          return Stream.fromEffectRepeat(poll).pipe(
            Stream.takeUntil((event) => event?.kind === "unavailable"),
            Stream.map((event) => encoder.encode(encodeOutputLine(event) + "\n")),
          );
        }),
      );
      return HttpServerResponse.stream(body, { headers, contentType: "application/x-ndjson" });
    }),
  );
