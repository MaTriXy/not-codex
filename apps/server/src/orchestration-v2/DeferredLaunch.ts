import type { ProjectId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";

import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { ThreadDeletionReactor } from "../orchestration/Services/ThreadDeletionReactor.ts";
import { makeEffectOutbox, TurnWorkspaceChanged, type TurnStart } from "./EffectOutbox.ts";
import { makeLaunchWorkspace } from "./LaunchWorkspace.ts";

class WorktreeLaunchError extends Schema.TaggedErrorClass<WorktreeLaunchError>()(
  "WorktreeLaunchError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}
const failLaunch = (detail: string) => Effect.fail(new WorktreeLaunchError({ detail }));

export const makeDeferredLaunch = (outbox: Effect.Success<typeof makeEffectOutbox>) =>
  Effect.gen(function* () {
    const git = yield* GitWorkflowService;
    const launchWorkspace = yield* makeLaunchWorkspace;
    const fs = yield* FileSystem.FileSystem;
    const deletions = yield* ThreadDeletionReactor;
    const broadcaster = yield* VcsStatusBroadcaster;

    return Effect.fn("DeferredLaunch.prepare")(function* (
      event: TurnStart,
      thread: { projectId: ProjectId; worktreePath: string | null; branch: string | null },
    ) {
      const launch = event.payload.deferredLaunch;
      const { worktreePath, branch, projectId } = thread;
      if (
        !launch ||
        projectId !== launch.projectId ||
        branch !== (launch.workspaceStrategy.branch ?? null)
      )
        return yield* new TurnWorkspaceChanged({});
      // A soft-deleted draft can reuse its ID. Wait for the prior incarnation
      // to release its terminals and sessions before acquiring either resource.
      yield* deletions.drainThrough(event.sequence);
      if (launch.workspaceStrategy.type === "root") {
        if (worktreePath !== null) return yield* new TurnWorkspaceChanged({});
        return yield* outbox.validateWorkspace(event, launch.projectRoot);
      }
      if (!worktreePath || !branch) return yield* new TurnWorkspaceChanged({});
      const phase = yield* outbox.preparations.phase(event);
      if (!phase || !(yield* outbox.validateWorkspace(event, worktreePath))) return false;
      const cwd = launch.projectRoot;
      if (yield* fs.exists(worktreePath)) {
        // A restart after git worktree add must not run git add again or adopt
        // an unrelated directory that appeared at the reserved path.
        const { refs } = yield* git.listRefs({ cwd, query: branch, refKind: "local" });
        if (
          !refs.some(
            (ref) => !ref.isRemote && ref.name === branch && ref.worktreePath === worktreePath,
          )
        )
          return yield* failLaunch(
            "The prepared checkout no longer matches its Git branch. Check the worktree before retrying.",
          );
      } else {
        if (phase !== "worktree")
          return yield* failLaunch(
            "The prepared checkout disappeared. Restore the worktree before retrying.",
          );
        const { worktree } = yield* launchWorkspace.createWorktree({
          cwd,
          branch,
          baseRef: launch.workspaceStrategy.baseRef,
          startFromOrigin: launch.workspaceStrategy.startFromOrigin,
          path: worktreePath,
        });
        if (worktree.path !== worktreePath || worktree.refName !== branch)
          return yield* new TurnWorkspaceChanged({});
      }
      yield* broadcaster.refreshStatus(worktreePath).pipe(Effect.ignore({ log: true }));
      if (phase === "released") return yield* outbox.validateWorkspace(event, worktreePath);
      if (phase === "setup")
        return yield* failLaunch(
          "Setup may have started before the server stopped. Check its terminal, then retry to continue without starting it again.",
        );
      if (phase === "uncertain" || !launch.runSetupScript)
        return yield* outbox.advancePreparation(event, phase, "released");
      if (!(yield* outbox.advancePreparation(event, "worktree", "setup"))) return false;
      yield* launchWorkspace.startSetup({
        threadId: event.payload.threadId,
        projectId,
        projectCwd: cwd,
        worktreePath,
      });
      return yield* outbox.advancePreparation(event, "setup", "released");
    });
  });
