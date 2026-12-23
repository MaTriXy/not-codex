import type { ScopedThreadRef } from "@notcodex/contracts";
import { create } from "zustand";
import { readThreadShell, supportsWorkspaceMove } from "./entities";

type Target = NonNullable<ReturnType<typeof readThreadShell>>;
export const useWorkspaceMove = create<{ thread: Target | null }>(() => ({ thread: null }));

export function openWorkspaceMove(ref: ScopedThreadRef) {
  const thread = readThreadShell(ref);
  if (thread && supportsWorkspaceMove(ref.environmentId)) useWorkspaceMove.setState({ thread });
}
