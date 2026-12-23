import * as Encoding from "effect/Encoding";
import { CheckpointRef, ProjectId, type ThreadId } from "@notcodex/contracts";

export const CHECKPOINT_REFS_PREFIX = "refs/notcodex/checkpoints";

export interface WorkspaceCheckpointBase {
  readonly turnCount: number;
  readonly ref: CheckpointRef;
}

export function workspaceBaseRef(threadId: ThreadId, eventId: string): CheckpointRef {
  return CheckpointRef.make(
    `${CHECKPOINT_REFS_PREFIX}/${Encoding.encodeBase64Url(threadId)}/workspace/${Encoding.encodeBase64Url(eventId)}`,
  );
}

export function checkpointRefForThreadTurn(
  threadId: ThreadId,
  turnCount: number,
  base?: WorkspaceCheckpointBase,
): CheckpointRef {
  if (base?.turnCount === turnCount) return base.ref;
  return CheckpointRef.make(
    `${CHECKPOINT_REFS_PREFIX}/${Encoding.encodeBase64Url(threadId)}/turn/${turnCount}`,
  );
}

export function resolveThreadWorkspaceCwd(input: {
  readonly thread: {
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  };
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly workspaceRoot: string;
  }>;
}): string | undefined {
  const worktreeCwd = input.thread.worktreePath ?? undefined;
  if (worktreeCwd) {
    return worktreeCwd;
  }

  return input.projects.find((project) => project.id === input.thread.projectId)?.workspaceRoot;
}
