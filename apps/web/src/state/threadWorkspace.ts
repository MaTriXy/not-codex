import type { ScopedThreadRef } from "@notcodex/contracts";
import { create } from "zustand";
import { readThreadShell, supportsWorkspaceMove } from "./entities";

type Target = NonNullable<ReturnType<typeof readThreadShell>>;
export const useWorkspaceMove = create<{ thread: Target | null; repair: boolean }>(() => ({
  thread: null,
  repair: false,
}));

export function openWorkspaceMove(ref: ScopedThreadRef, repair = false) {
  const thread = readThreadShell(ref);
  if (thread && !thread.sideChatOf && supportsWorkspaceMove(ref.environmentId))
    useWorkspaceMove.setState({ thread, repair });
}
