import type { ThreadId } from "@notcodex/contracts";
import { threadRequestPhase, type AgentAwarenessChildWait } from "@notcodex/shared/agentAwareness";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { AwarenessThread } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

interface Pending extends AgentAwarenessChildWait {
  readonly request: string;
  readonly ancestors: readonly ThreadId[];
  readonly root: ThreadId;
}

function pending(id: ThreadId, row: AwarenessThread): Pending | null {
  const shell = Option.getOrNull(row.thread);
  const path = row.ancestors;
  const root = path?.at(-1);
  if (!shell || shell.archivedAt || !root || !path || row.coordinatorQuestion) return null;
  const phase = threadRequestPhase(shell);
  if (!phase) return null;
  return {
    threadId: id,
    phase,
    root,
    ancestors: path,
    request: JSON.stringify([id, phase, row.waitId ?? null]),
    updatedAt: row.waitAt ?? shell.updatedAt,
  };
}

// Only keep live waits. Never retain the approval contents, task prompt,
// or provider session. The projection owns the relationship and its lifetime.
export function makeChildWaits<E>(load: (id: ThreadId) => Effect.Effect<AwarenessThread, E>) {
  const children = new Map<ThreadId, Pending>();
  const current = (id: ThreadId, row: AwarenessThread) => {
    const next = pending(id, row);
    const previous = children.get(id);
    // A title edit is not another request. Preserve its original alert time
    // when a sibling temporarily occupies the parent's notification.
    if (next && previous?.request === next.request && previous.root === next.root) {
      return { ...next, updatedAt: previous.updatedAt };
    }
    return next;
  };
  const read = Effect.fnUntraced(function* (id: ThreadId) {
    const row = yield* load(id);
    const self = current(id, row);
    const previous = children.get(id);
    const refresh = new Set<ThreadId>();
    if (previous) refresh.add(previous.root);
    if (self) refresh.add(self.root);
    let child: Pending | null = null;
    // A request can resolve while notifications are disabled. Verify each
    // affected path before publishing, including an archived intermediate.
    const changed = new Map<ThreadId, Pending | null>([[id, self]]);
    for (const [childId, last] of children) {
      if (!last.ancestors.includes(id)) continue;
      const next = current(childId, yield* load(childId));
      changed.set(childId, next);
      if (next?.root !== last.root) {
        refresh.add(last.root);
        if (next) refresh.add(next.root);
        else refresh.add(childId);
      }
      if (next?.root !== id) continue;
      if (
        !child ||
        next.updatedAt > child.updatedAt ||
        (next.updatedAt === child.updatedAt && next.threadId > child.threadId)
      )
        child = next;
    }
    for (const [childId, wait] of changed) {
      if (wait) children.set(childId, wait);
      else children.delete(childId);
    }
    refresh.delete(id);
    return { row, child, routed: self !== null, refresh: [...refresh] };
  });
  return { read, clear: () => children.clear() };
}
