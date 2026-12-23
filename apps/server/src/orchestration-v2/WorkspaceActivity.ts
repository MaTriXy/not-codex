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
  function move<A, E, R>(target: ThreadId | readonly ThreadId[], write: Effect.Effect<A, E, R>) {
    const ids = typeof target === "string" ? [target] : target;
    return Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (ids.some((threadId) => busy.has(threadId) || moving.has(threadId)))
          return Effect.fail(
            new OrchestrationCommandInvariantError({
              commandType:
                typeof target === "string" ? "thread.workspace.move" : "project.workspace.repair",
              detail: "A thread is saving a checkpoint. Try again after it finishes.",
            }),
          );
        for (const id of ids) moving.add(id);
        return Effect.void;
      }),
      () => write,
      () =>
        Effect.sync(() => {
          for (const id of ids) moving.delete(id);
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

export const workspaceDirectoryStatus = (fs: FileSystem.FileSystem, root: string) =>
  fs.stat(root).pipe(
    Effect.match({
      onSuccess: (info) =>
        info.type === "Directory" ? ("directory" as const) : ("not-directory" as const),
      onFailure: (error) =>
        error.reason._tag === "NotFound" ? ("missing" as const) : ("unknown" as const),
    }),
    Effect.timeoutOption("3 seconds"),
    Effect.map(Option.getOrElse(() => "unknown" as const)),
  );

// A timeout, an unreadable directory or a file in place of a directory
// does not prove that a shared workspace disappeared.
export const workspaceIsMissing = (fs: FileSystem.FileSystem, root: string) =>
  workspaceDirectoryStatus(fs, root).pipe(Effect.map((status) => status === "missing"));
