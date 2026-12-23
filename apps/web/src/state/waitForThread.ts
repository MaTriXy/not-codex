import { waitForThreadState as waitForState } from "@notcodex/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@notcodex/contracts";
import type { Atom } from "effect/unstable/reactivity";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "./threads";

// A new fork has no messages or session yet. Its route becomes valid
// when the shell subscription catches up with the command receipt.
export function waitForThreadShell(threadRef: ScopedThreadRef, timeoutMs = 5000) {
  return waitForThreadState(
    environmentThreadShells.threadShellAtom(threadRef),
    (thread) => thread !== null,
    timeoutMs,
  );
}

export async function waitForThreadState<A>(
  threadAtom: Atom.Atom<A>,
  ready: (thread: A) => boolean,
  timeoutMs: number,
): Promise<boolean> {
  return waitForState(appAtomRegistry, threadAtom, ready, timeoutMs);
}
