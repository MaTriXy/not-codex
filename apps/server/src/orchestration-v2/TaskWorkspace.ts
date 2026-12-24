import * as Effect from "effect/Effect";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
export const taskWorktree = Effect.fn("Task.worktree")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  cwd: string,
  key: string,
) {
  const baseRef = (yield* spawner
    .string(ChildProcess.make("git", ["rev-parse", "--verify", "HEAD"], { cwd }))
    .pipe(Effect.timeout("5 seconds"))).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseRef)) return;
  return { type: "worktree" as const, branch: "notcodex/task-" + key.slice(0, 12), baseRef };
});
