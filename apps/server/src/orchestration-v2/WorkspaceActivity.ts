import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";

// Checkpoints dispatch commands themselves. Waiting for one inside the command
// queue would deadlock. Reserve the thread before enqueueing checkpoint work.
export function makeWorkspaceActivity() {
  const busy = new Map<ThreadId, number>();
  const moving = new Set<ThreadId>();
  const lastMove = new Map<ThreadId, { sequence: number; at: number }>();
  function reserve(threadId: ThreadId, origin: { sequence: number } | { createdAt: string }) {
    const last = lastMove.get(threadId);
    if (
      moving.has(threadId) ||
      (last &&
        ("sequence" in origin
          ? origin.sequence <= last.sequence
          : Date.parse(origin.createdAt) < last.at))
    )
      return null;
    busy.set(threadId, (busy.get(threadId) ?? 0) + 1);
    return () => {
      const left = (busy.get(threadId) ?? 1) - 1;
      if (left) busy.set(threadId, left);
      else busy.delete(threadId);
    };
  }
  function move<A, E, R>(threadId: ThreadId, write: Effect.Effect<A, E, R>) {
    return Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (busy.has(threadId) || moving.has(threadId))
          return Effect.fail(
            new OrchestrationCommandInvariantError({
              commandType: "thread.workspace.move",
              detail: "This thread is saving a checkpoint. Try again after it finishes.",
            }),
          );
        moving.add(threadId);
        return Effect.void;
      }),
      () => write,
      () =>
        Effect.sync(() => {
          moving.delete(threadId);
        }),
    );
  }
  return {
    reserve,
    move,
    moved: (threadId: ThreadId, sequence: number, at: string) =>
      lastMove.set(threadId, { sequence, at: Date.parse(at) }),
    forget: (threadId: ThreadId) => lastMove.delete(threadId),
  };
}

export const resolveWorkspaceDirectory = (fs: FileSystem.FileSystem, selected: string) =>
  fs.realPath(selected).pipe(
    Effect.flatMap((dir) =>
      fs.stat(dir).pipe(Effect.map((info) => (info.type === "Directory" ? dir : undefined))),
    ),
    Effect.orElseSucceed(() => undefined),
    Effect.timeoutOption("3 seconds"),
    Effect.map(Option.getOrUndefined),
  );
