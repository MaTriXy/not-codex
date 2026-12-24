import {
  PullRequestBusyError,
  CommandId,
  ThreadId,
  ThreadLinkedPullRequest,
  ThreadPullRequestDiscovery,
  type ThreadPullRequestSnapshot,
  type PullRequestDetail,
  type OrchestrationCommand,
} from "@notcodex/contracts";
import { makeDrainableWorker } from "@notcodex/shared/DrainableWorker";
import {
  threadPullRequests,
  visibleThreadPullRequests,
  matchesLinkedPullRequestUrl,
  parseChangeRequestUrl,
} from "@notcodex/shared/sourceControl";
import {
  type PullRequestStatusDetail,
  matchesThreadPullRequest,
  pullRequestDetailToVcsStatus,
} from "@notcodex/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { GitHubCliRateLimitError } from "../sourceControl/GitHubCli.ts";
import { forkParked } from "../serverActivation.ts";

const isQuotaError = Schema.is(GitHubCliRateLimitError);
const isBusyError = Schema.is(PullRequestBusyError);
const minute = 60_000;
const decodeLinks = Schema.decodeUnknownEffect(
  Schema.Struct({
    threadId: ThreadId,
    parentPrimary: Schema.NullOr(Schema.fromJsonString(ThreadLinkedPullRequest)),
    parentAdditional: Schema.NullOr(Schema.fromJsonString(Schema.Array(ThreadLinkedPullRequest))),
    linkedPullRequest: Schema.NullOr(Schema.fromJsonString(ThreadLinkedPullRequest)),
    additionalPullRequests: Schema.NullOr(
      Schema.fromJsonString(Schema.Array(ThreadLinkedPullRequest)),
    ),
    pullRequestDiscovery: Schema.NullOr(Schema.fromJsonString(ThreadPullRequestDiscovery)),
  }),
);
type Entry = { threadId: ThreadId; link: ThreadLinkedPullRequest; branch: boolean };
type Update = Extract<
  OrchestrationCommand,
  { type: "thread.pull-request.snapshot" }
>["updates"][number];

// The CLI reports quota exhaustion without a reset timestamp. Limit the pause
// to this repository's credentials, and never block interactive operations.
export function snapshotPauseMs(error: unknown) {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error)) {
    if (isQuotaError(error)) return 15 * minute;
    if (isBusyError(error)) return error.retryAfterMs;
    seen.add(error);
    error = error.cause;
  }
  return 0;
}

export function snapshotInterval(snapshot: ThreadPullRequestSnapshot | undefined, now: number) {
  if (!snapshot) return 0;
  if (snapshot.state === "open")
    return now - Date.parse(snapshot.updatedAt) >= 30 * minute ? 5 * minute : minute;
  if (
    snapshot.terminalAt &&
    (snapshot.state === "merged" || now - Date.parse(snapshot.terminalAt) >= 24 * 60 * minute)
  )
    return Infinity;
  return 15 * minute;
}

export function snapshotUpdate(
  { link, branch }: Entry,
  detail: PullRequestStatusDetail &
    Pick<
      PullRequestDetail,
      | "projectId"
      | "updatedAt"
      | "provider"
      | "mergeability"
      | "additions"
      | "deletions"
      | "changedFiles"
      | "isDraft"
    >,
  syncedAt: string,
): Update | null {
  const status = pullRequestDetailToVcsStatus(detail);
  if (detail.projectId !== link.projectId || !matchesThreadPullRequest(link, status)) return null;
  const previous = link.snapshot;
  const snapshot: ThreadPullRequestSnapshot = {
    ...status,
    provider: detail.provider,
    isDraft: detail.isDraft,
    updatedAt: detail.updatedAt,
    syncedAt,
    mergeability:
      detail.provider === "github" &&
      detail.state === "open" &&
      detail.mergeability === "unknown" &&
      previous?.state === "open"
        ? previous.mergeability
        : detail.mergeability,
    additions: detail.additions,
    deletions: detail.deletions,
    changedFiles: detail.changedFiles,
  };
  if (
    previous &&
    (Date.parse(previous.updatedAt) > Date.parse(detail.updatedAt) ||
      (previous.state === "merged" && snapshot.state !== "merged") ||
      Equal.equals({ ...previous, syncedAt }, snapshot))
  )
    return null;
  return {
    projectId: link.projectId,
    expectedUrl: link.url,
    expectedLinkedAt: link.linkedAt ?? null,
    expectedSyncedAt: previous?.syncedAt ?? null,
    branch,
    snapshot,
  };
}

const protect = <E>(operation: Effect.Effect<void, E>) =>
  operation.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logDebug("PR snapshot refresh failed", cause),
    ),
  );

export const makePullRequestSyncReactor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const service = yield* PullRequestService;
  const crypto = yield* Crypto.Crypto;

  const start = Effect.fn("PullRequestSyncReactor.start")(function* () {
    const paused = new Map<string, number>();
    const reads = new Map<string, { at: number; backoff: number }>();
    const refresh = Effect.fn("PullRequestSyncReactor.refresh")(function* (id: ThreadId | null) {
      const rows = yield* sql`
        SELECT t.thread_id AS threadId,t.linked_pull_request_json AS linkedPullRequest,
        t.additional_pull_requests_json AS additionalPullRequests,
        t.pull_request_discovery_json AS pullRequestDiscovery,
        parent.linked_pull_request_json AS parentPrimary,
        parent.additional_pull_requests_json AS parentAdditional
        FROM projection_threads t
        LEFT JOIN orchestration_v2_thread_forks f ON f.thread_id=t.thread_id
        LEFT JOIN projection_threads parent ON parent.thread_id=json_extract(f.source_json,'$.sideChatOf.threadId')
          AND (parent.settled_at IS NOT NULL OR parent.settled_override='settled')
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
        AND t.settled_override IS NOT 'settled' AND t.settled_at IS NULL
        AND (t.linked_pull_request_json IS NOT NULL OR json_type(t.pull_request_discovery_json,'$.branchPullRequest')='object')
        AND ${id === null ? sql`1` : sql`t.thread_id=${id}`}
        ORDER BY t.updated_at DESC`;
      const groups = new Map<string, (Entry & { scope: string })[]>();
      for (const row of rows) {
        const thread = yield* decodeLinks(row).pipe(Effect.orElseSucceed(() => null));
        if (!thread) continue;
        const inherited = threadPullRequests({
          linkedPullRequest: thread.parentPrimary,
          additionalPullRequests: thread.parentAdditional,
        });
        for (const link of visibleThreadPullRequests(thread)) {
          if (
            link.linkedAt &&
            inherited.some(
              (parent) =>
                parent.linkedAt === link.linkedAt &&
                parent.projectId === link.projectId &&
                matchesLinkedPullRequestUrl(parent, link.url),
            )
          )
            continue;
          const ref = parseChangeRequestUrl(link.url);
          if (!ref || ref.number !== link.number) continue;
          const key = [link.projectId, ref.host, ref.repository, ref.number].join("\u0000");
          const entry = {
            threadId: thread.threadId,
            link,
            branch: !thread.linkedPullRequest,
            scope: [link.projectId, ref.host].join("\u0000"),
          };
          const group = groups.get(key);
          if (group) group.push(entry);
          else groups.set(key, [entry]);
        }
      }
      if (id === null) for (const key of reads.keys()) if (!groups.has(key)) reads.delete(key);
      const time = yield* DateTime.now;
      const now = DateTime.toEpochMillis(time);
      const updates = new Map<ThreadId, Update[]>();
      for (const [scope, until] of paused) if (until <= now) paused.delete(scope);
      const due = [...groups].filter(([key, entries]) => {
        if (paused.has(entries[0]!.scope)) return false;
        const read = reads.get(key);
        if (read?.backoff && now - read.at < read.backoff) return false;
        return entries.some(({ link }) => {
          const interval = snapshotInterval(link.snapshot, now);
          return interval !== Infinity && (interval === 0 || !read || now - read.at >= interval);
        });
      });
      // Oldest first so a large project cannot starve its least recently active threads.
      due.sort(([a], [b]) => (reads.get(a)?.at ?? 0) - (reads.get(b)?.at ?? 0));
      yield* Effect.forEach(
        due.slice(0, 48),
        ([key, entries]) =>
          protect(
            Effect.gen(function* () {
              const { link, scope } = entries[0]!;
              if (paused.has(scope)) return;
              const detail = yield* service
                .detail(
                  { projectId: link.projectId, repository: link.repository, number: link.number },
                  { allowStale: false },
                )
                .pipe(
                  Effect.catch((error) =>
                    Effect.gen(function* () {
                      const wait = snapshotPauseMs(error);
                      if (wait) {
                        const retryAt = DateTime.toEpochMillis(yield* DateTime.now) + wait;
                        paused.set(scope, Math.max(paused.get(scope) ?? 0, retryAt));
                      }
                      return null;
                    }),
                  ),
                );
              if (!detail || !matchesThreadPullRequest(link, detail)) {
                if (paused.has(scope)) return;
                const delay = (reads.get(key)?.backoff ?? 0) * 2;
                reads.set(key, {
                  at: now,
                  backoff: Math.min(15 * minute, Math.max(minute, delay)),
                });
                return;
              }
              reads.set(key, { at: now, backoff: 0 });
              for (const entry of entries) {
                const change = snapshotUpdate(entry, detail, DateTime.formatIso(time));
                if (!change) continue;
                const list = updates.get(entry.threadId);
                if (list) list.push(change);
                else updates.set(entry.threadId, [change]);
              }
            }),
          ),
        { concurrency: 2, discard: true },
      );
      for (const [threadId, changes] of updates) {
        const commandId = CommandId.make("server:pr-snapshot:" + (yield* crypto.randomUUIDv4));
        yield* protect(
          engine
            .dispatch({
              type: "thread.pull-request.snapshot",
              commandId,
              threadId,
              updates: changes,
            })
            .pipe(Effect.asVoid),
        );
      }
    });
    const pending = new Set<ThreadId | null>();
    const worker = yield* makeDrainableWorker((id: ThreadId | null) =>
      Effect.suspend(() => {
        pending.delete(id);
        return protect(refresh(id));
      }),
    );
    const enqueue = (id: ThreadId | null) =>
      Effect.suspend(() => {
        if (pending.has(id)) return Effect.void;
        pending.add(id);
        return worker.enqueue(id);
      });
    const events = yield* engine.subscribeDomainEvents;
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        if (
          event.type === "thread.unsettled" ||
          event.type === "thread.unarchived" ||
          event.type === "thread.created"
        )
          return enqueue(event.payload.threadId);
        if (
          event.type === "thread.meta-updated" &&
          !event.commandId?.startsWith("server:pr-snapshot:") &&
          (event.payload.linkedPullRequest !== undefined ||
            event.payload.pullRequestDiscovery !== undefined)
        )
          return enqueue(event.payload.threadId);
        return Effect.void;
      }),
    );
    yield* forkParked(enqueue(null).pipe(Effect.andThen(Effect.sleep("1 minute")), Effect.forever));
  });
  return { start };
});
