import { CommandId, type ThreadId } from "@notcodex/contracts";
import { isTemporaryWorktreeBranch } from "@notcodex/shared/git";
import { makeKeyedCoalescingWorker } from "@notcodex/shared/KeyedCoalescingWorker";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { forkParked } from "../serverActivation.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";

export const makeReconcile = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const git = yield* GitWorkflowService;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;

  return Effect.fn("WorktreeBranchSync.reconcile")(function* (cwd: string, branch: string | null) {
    if (!branch || isTemporaryWorktreeBranch(branch)) return;
    // A removed worktree may leave a directory inside another checkout.
    // Git would otherwise report the parent repository's branch.
    if (!(yield* fs.exists(path.join(cwd, ".git")))) return;
    const rows = yield* sql<{ id: ThreadId; worktree: string; branch: string | null }>`SELECT
        thread_id AS id, worktree_path AS worktree, branch
      FROM projection_threads t WHERE deleted_at IS NULL AND worktree_path IS NOT NULL
        AND branch IS NOT ${branch}
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox e
          WHERE e.thread_id=t.thread_id AND e.effect_type IN ('provider-turn.start','provider-turn.prepare-failed')
          AND (e.status='pending' OR e.effect_type='provider-turn.prepare-failed')
          AND json_type(e.payload_json,'$.branch') IS NOT NULL)
      ORDER BY archived_at IS NOT NULL, updated_at, thread_id`;
    // Resolve each spelling only once per observation. A symlink may point
    // elsewhere after a checkout is removed and later recreated.
    const matching = new Set<string>();
    yield* Effect.forEach(
      new Set(rows.map((row) => row.worktree)),
      (worktree) =>
        Effect.gen(function* () {
          if (
            worktree === cwd ||
            (yield* fs.realPath(worktree).pipe(Effect.orElseSucceed(() => null))) === cwd
          )
            matching.add(worktree);
        }),
      { concurrency: 16, discard: true },
    );
    if (matching.size === 0 || (yield* git.currentBranch(cwd)) !== branch) return;
    for (const row of rows) {
      if (!matching.has(row.worktree)) continue;
      yield* engine
        .dispatch({
          type: "thread.meta.update",
          commandId: CommandId.make("server:worktree-branch:" + (yield* crypto.randomUUIDv4)),
          threadId: row.id,
          branch,
          expectedBranch: row.branch,
          expectedWorktreePath: row.worktree,
        })
        .pipe(Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void));
    }
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const vcs = yield* VcsStatusBroadcaster;
    const reconcile = yield* makeReconcile;
    const changes = yield* makeKeyedCoalescingWorker({
      merge: (_, next: string | null) => next,
      process: (cwd: string, branch: string | null) =>
        reconcile(cwd, branch).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) => Effect.logWarning("Could not update worktree branches", { cwd, cause }),
          ),
        ),
    });
    yield* forkParked(
      Stream.runForEach(vcs.streamBranchChanges, ({ cwd, refName }) =>
        changes.enqueue(cwd, refName),
      ),
    );
  }),
);
