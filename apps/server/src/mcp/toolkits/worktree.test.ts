import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { SuppressRepositoryCommands } from "../../vcs/GitVcsDriver.ts";
import { resolveWorktreeBase } from "./worktree.ts";

describe("worktree handoff base", () => {
  it.effect("reads the current branch directly only for an implicit base", () =>
    Effect.gen(function* () {
      const repositoryRoot = vi.fn(() =>
        SuppressRepositoryCommands.pipe(
          Effect.map((suppressed) => (suppressed ? "/project" : null)),
        ),
      );
      const currentBranch = vi.fn(() => Effect.succeed("current"));
      const git = { repositoryRoot, currentBranch };
      expect(yield* resolveWorktreeBase(git, "/project/pkg", "main")).toBe("main");
      expect(currentBranch).not.toHaveBeenCalled();
      expect(yield* resolveWorktreeBase(git, "/project/pkg", undefined)).toBe("current");
      expect(currentBranch).toHaveBeenCalledWith("/project/pkg");
      expect(repositoryRoot).toHaveBeenCalledTimes(2);
    }),
  );
  it.effect("rejects a missing repository even with an explicit base", () =>
    Effect.gen(function* () {
      const git = { repositoryRoot: () => Effect.succeed(null), currentBranch: vi.fn() };
      expect(yield* resolveWorktreeBase(git, "/missing", "main").pipe(Effect.flip)).toMatch(
        /not a Git repository/,
      );
      expect(git.currentBranch).not.toHaveBeenCalled();
    }),
  );
  it.effect("requires a valid explicit base for a detached or unsafe branch", () =>
    Effect.gen(function* () {
      const git = {
        repositoryRoot: () => Effect.succeed("/project"),
        currentBranch: () => Effect.succeed(null),
      };
      expect(yield* resolveWorktreeBase(git, "/project", undefined).pipe(Effect.flip)).toMatch(
        /Specify a base branch/,
      );
      expect(yield* resolveWorktreeBase(git, "/project", "--detach").pipe(Effect.flip)).toMatch(
        /Specify a base branch/,
      );
      expect(yield* resolveWorktreeBase(git, "/project", "main")).toBe("main");
    }),
  );
});
