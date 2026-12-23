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
  const getThread = () => appAtomRegistry.get(threadAtom);
  const thread = getThread();

  if (ready(thread)) {
    return true;
  }

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | null = null;
    const finish = (result: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId !== null) {
        globalThis.clearTimeout(timeoutId);
      }
      unsubscribe();
      resolve(result);
    };

    const unsubscribe = appAtomRegistry.subscribe(threadAtom, (thread) => {
      if (!ready(thread)) {
        return;
      }
      finish(true);
    });

    if (ready(getThread())) {
      finish(true);
      return;
    }

    timeoutId = globalThis.setTimeout(() => {
      finish(false);
    }, timeoutMs);
  });
}
