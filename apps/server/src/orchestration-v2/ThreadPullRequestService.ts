import { CommandId, type ProjectId, type ThreadId } from "@notcodex/contracts";
import { makeDrainableWorker } from "@notcodex/shared/DrainableWorker";
import { parseChangeRequestUrl } from "@notcodex/shared/sourceControl";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { GitManager } from "../git/GitManager.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../serverActivation.ts";

import { makePullRequestSyncReactor } from "./PullRequestSyncReactor.ts";
import { makeNoPullRequestRechecks } from "./noPullRequestRechecks.ts";

interface Candidate {
  threadId: ThreadId;
  projectId: ProjectId;
  workspaceRoot: string;
  worktreePath: string | null;
  branch: string;
  createdAt: string;
  updatedAt: string;
  settled: number;
  expectedUrl: string | null;
}

export class ThreadPullRequestService extends Context.Service<
  ThreadPullRequestService,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("notcodex/orchestration-v2/ThreadPullRequestService") {}

export const layer = Layer.effect(
  ThreadPullRequestService,
  Effect.gen(function* () {
    const snapshots = yield* makePullRequestSyncReactor;
    const engine = yield* OrchestrationEngineService;
    const git = yield* GitManager;
    const identities = yield* RepositoryIdentityResolver;
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const crypto = yield* Crypto.Crypto;

    const rechecks = makeNoPullRequestRechecks();
    const protect = <E>(effect: Effect.Effect<void, E>) =>
      effect.pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.logDebug("Thread pull request lookup failed", cause),
        ),
      );

    const discover = Effect.fn("ThreadPullRequestService.discover")(function* (
      key: string,
      group: Candidate[],
      cwd: string,
      refresh: boolean,
    ) {
      const first = group[0]!;
      const { branch, projectId, workspaceRoot } = first;
      const identity = yield* identities.resolve(workspaceRoot, { refresh });
      if (!identity) return;
      const pr = yield* git.branchPullRequest({ cwd, branch, refresh });
      rechecks.record(key, yield* Clock.currentTimeMillis, pr !== null);
      // A missing remote ref or unavailable provider cannot disprove a saved association.
      if (!pr) return;
      const ref = parseChangeRequestUrl(pr.url);
      if (
        !ref ||
        ref.number !== pr.number ||
        ref.host + "/" + ref.repository !== identity.canonicalKey.toLowerCase()
      )
        return;
      const changed = group.filter(
        (row) =>
          row.expectedUrl !== pr.url &&
          (pr.state === "open" ||
            !pr.terminalAt ||
            Date.parse(pr.terminalAt) >= Date.parse(row.createdAt)),
      );
      if (!changed.length) return;

      const current = yield* git.branchPullRequest({ cwd, branch, refresh: true });
      if (current?.url !== pr.url || current.number !== pr.number || current.state !== pr.state)
        return;
      const confirmed = yield* identities.resolve(workspaceRoot, { refresh: true });
      if (confirmed?.canonicalKey !== identity.canonicalKey) return;
      for (const { threadId, worktreePath, expectedUrl } of changed) {
        const commandId = CommandId.make("server:pr-sync:" + (yield* crypto.randomUUIDv4));
        yield* protect(
          engine
            .dispatch({
              type: "thread.pull-request.sync",
              commandId,
              threadId,
              projectId,
              workspaceRoot,
              worktreePath,
              branch,
              expectedUrl,
              branchPullRequest: {
                projectId,
                repository: ref.repository,
                number: ref.number,
                url: pr.url,
              },
            })
            .pipe(Effect.asVoid),
        );
      }
    });

    const scan = Effect.fn("ThreadPullRequestService.scan")(function* (
      id: ThreadId | null,
      refresh: boolean,
      initial: boolean,
    ) {
      const eligibility =
        id !== null
          ? sql`t.thread_id = ${id}`
          : sql`(t.settled_at IS NULL AND t.settled_override IS NOT 'settled'
        OR (${initial ? 1 : 0} AND t.thread_id IN (
          SELECT thread_id FROM projection_threads WHERE deleted_at IS NULL AND archived_at IS NULL
            AND branch IS NOT NULL AND (settled_at IS NOT NULL OR settled_override = 'settled')
          ORDER BY updated_at DESC LIMIT 64
        )))`;
      const rows = yield* sql<Candidate>`
      SELECT t.thread_id AS threadId,t.project_id AS projectId,p.workspace_root AS workspaceRoot,
        t.worktree_path AS worktreePath,t.branch,t.created_at AS createdAt,t.updated_at AS updatedAt,
        (t.settled_at IS NOT NULL OR t.settled_override IS 'settled') AS settled,
        json_extract(t.pull_request_discovery_json,'$.branchPullRequest.url') AS expectedUrl
      FROM projection_threads t JOIN projection_projects p ON p.project_id=t.project_id
      WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.archived_at IS NULL
        AND t.branch IS NOT NULL AND ${eligibility}
      ORDER BY t.updated_at DESC`;
      const groups = new Map<string, { cwd: string; threads: Candidate[] }>();
      for (const row of rows) {
        const cwd =
          row.worktreePath &&
          (yield* fs
            .exists(path.join(row.worktreePath, ".git"))
            .pipe(Effect.orElseSucceed(() => true)))
            ? row.worktreePath
            : row.workspaceRoot;
        const key = [row.projectId, row.workspaceRoot, cwd, row.branch].join("\u0000");
        const existing = groups.get(key);
        if (existing) existing.threads.push(row);
        else groups.set(key, { cwd, threads: [row] });
      }
      const scheduled = new Map(
        id === null
          ? [...groups].filter(([, group]) =>
              group.threads.every((row) => row.expectedUrl === null && !row.settled),
            )
          : [],
      );
      if (id === null) rechecks.retain(groups);
      const selected = rechecks.select(
        yield* Clock.currentTimeMillis,
        // Rows arrive in most recently updated order.
        Array.from(scheduled, ([key, group]) => ({
          key,
          activityAtMs: Date.parse(group.threads[0]!.updatedAt),
        })),
      );
      yield* Effect.forEach(
        groups,
        ([key, { cwd, threads }]) =>
          scheduled.has(key) && !selected.has(key)
            ? Effect.void
            : protect(discover(key, threads, cwd, refresh)),
        { concurrency: 3, discard: true },
      );
    });

    const start = Effect.fn("ThreadPullRequestService.start")(function* () {
      yield* snapshots.start();
      const pending = new Map<ThreadId, boolean>();
      const worker = yield* makeDrainableWorker((id: ThreadId) =>
        Effect.gen(function* () {
          const refresh = pending.get(id) ?? false;
          pending.delete(id);
          yield* protect(scan(id, refresh, false));
        }),
      );
      const enqueue = (id: ThreadId, refresh: boolean) => {
        const queued = pending.get(id);
        pending.set(id, queued || refresh);
        return queued === undefined ? worker.enqueue(id) : Effect.void;
      };
      const events = yield* engine.subscribeDomainEvents;
      yield* forkParked(
        Stream.runForEach(events, (event) => {
          switch (event.type) {
            case "thread.created":
            case "thread.unarchived":
              return enqueue(event.payload.threadId, false);
            case "thread.meta-updated":
              if (event.payload.branch !== undefined || event.payload.worktreePath !== undefined)
                return enqueue(event.payload.threadId, false);
              break;
            case "thread.reverted":
            case "thread.unsettled":
              return enqueue(event.payload.threadId, true);
            case "thread.session-set": {
              const { session, threadId } = event.payload;
              if (
                !session.activeTurnId &&
                session.status !== "starting" &&
                session.status !== "running"
              )
                return enqueue(threadId, true);
              break;
            }
          }
          return Effect.void;
        }),
      );
      yield* forkParked(
        Effect.gen(function* () {
          yield* protect(scan(null, false, true));
          return yield* Effect.sleep("1 minute").pipe(
            Effect.andThen(protect(scan(null, false, false))),
            Effect.forever,
          );
        }),
      );
    });
    return { start };
  }),
);
