import type { OrchestrationSession } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";

import { mapAtomCommandResult, type AtomCommandResult } from "./runtime.ts";

type SessionState = Pick<OrchestrationSession, "status"> | null | undefined;

export const WORKTREE_CHANGE_BLOCKED_REASON =
  "This chat cannot change folders while the agent is working. Stop the turn or wait for it to finish.";

/**
 * True while a turn runs or is about to run, which is when a chat offers Stop.
 * A failed session can keep its last turn id, so the id alone must not count:
 * the user would have nothing to stop and could never change folders.
 */
export function isSessionTurnActive(session: SessionState): boolean {
  return session?.status === "starting" || session?.status === "running";
}

/** True when a choice would move the chat to another folder under a running turn. */
export function isWorktreeChangeBlocked(input: {
  readonly session: SessionState;
  readonly currentWorktreePath: string | null;
  readonly nextWorktreePath: string | null;
}): boolean {
  return input.nextWorktreePath !== input.currentWorktreePath && isSessionTurnActive(input.session);
}

/**
 * Call this before any step of a folder change, such as a checkout.
 * Continue only on success: the server has then accepted the stop. It processes
 * the stop before any later turn, so no new turn reuses the old session.
 */
export async function prepareWorktreeChange<E>(input: {
  readonly session: SessionState;
  readonly stopSession: () => Promise<AtomCommandResult<unknown, E>>;
}): Promise<AtomCommandResult<void, E | Error>> {
  if (isSessionTurnActive(input.session)) {
    return AsyncResult.failure(Cause.fail(new Error(WORKTREE_CHANGE_BLOCKED_REASON)));
  }
  if (!input.session || input.session.status === "stopped") return AsyncResult.success(undefined);
  return mapAtomCommandResult(await input.stopSession(), () => undefined);
}
