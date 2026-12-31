import { isSessionTurnActive } from "@notcodex/shared/orchestrationTiming";
import type { OrchestrationSession } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";

import { mapAtomCommandResult, type AtomCommandResult } from "./runtime.ts";

type SessionState = Pick<OrchestrationSession, "status" | "activeTurnId"> | null | undefined;

export const WORKTREE_CHANGE_BLOCKED_REASON =
  "This chat cannot change folders while the agent is working. Stop the turn or wait for it to finish.";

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
 * Continue only on success: the old session then no longer uses the old folder.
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
