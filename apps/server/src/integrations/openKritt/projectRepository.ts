import type { OpenKrittProjectSource } from "@notcodex/contracts/integrations/openKritt";
import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { validateOpenKrittRemoteIdentity } from "./source.ts";

const COMMIT = /^[0-9a-f]{40}$/;

/** What a scan and a fix need to know about the Git repository of a project. */
export const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  /** The first line that Git prints, or null when the command fails. */
  const line = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "OpenKritt.projectRepository",
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: 10_000,
        maxOutputBytes: 16_384,
      })
      .pipe(
        Effect.map(({ exitCode, stdout }) =>
          exitCode === 0 ? (stdout.split("\n", 1)[0]?.trim() ?? "") : null,
        ),
        Effect.orElseSucceed(() => null),
      );

  /** The GitHub repository that `origin` names. Its address can hold a credential, so only the name leaves here. */
  const repoFull = Effect.fn("OpenKritt.repoFull")(function* (cwd: string) {
    const remote = yield* line(cwd, ["remote", "get-url", "origin"]);
    if (remote === null) return null;
    return yield* Effect.try({
      try: () => validateOpenKrittRemoteIdentity(remote).repoFull,
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
  });

  return {
    repoFull,
    hasCommit: Effect.fn("OpenKritt.hasCommit")(function* (cwd: string, sha: string) {
      if (!COMMIT.test(sha)) return false;
      return (yield* line(cwd, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`])) === sha;
    }),
    /** The commit that the project is at, or null when Open Kritt cannot fetch this repository. */
    head: Effect.fn("OpenKritt.head")(function* (
      cwd: string,
    ): Effect.fn.Return<OpenKrittProjectSource["remote"]> {
      const [name, commitSha] = yield* Effect.all(
        [repoFull(cwd), line(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])],
        { concurrency: 2 },
      );
      if (name === null || commitSha === null || !COMMIT.test(commitSha)) return null;
      const [dirty, remoteBranch] = yield* Effect.all(
        [
          git.statusDetailsLocal(cwd, { includeNumstat: false, includeDivergence: false }).pipe(
            Effect.map((status) => status.hasWorkingTreeChanges),
            // When Git cannot tell, the person gets the warning.
            Effect.orElseSucceed(() => true),
          ),
          line(cwd, [
            "for-each-ref",
            "--count=1",
            `--contains=${commitSha}`,
            "--format=%(refname)",
            "refs/remotes/origin",
          ]),
        ],
        { concurrency: 2 },
      );
      return {
        repoFull: name,
        commitSha,
        dirty,
        unpushed: remoteBranch === null || remoteBranch === "",
      };
    }),
  };
});
