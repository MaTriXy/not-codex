// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import type {
  OrchestrationProjectShell,
  OrchestrationShellStreamItem,
  OrchestrationThreadShell,
  OrchestrationThreadShellPatch,
  ThreadId,
} from "@notcodex/contracts";
import * as Equal from "effect/Equal";
import * as Stream from "effect/Stream";

export function projectIdentitiesDigest(
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "repositoryIdentity">>,
): string {
  const hash = NodeCrypto.createHash("sha256");
  for (const project of projects) {
    hash.update(JSON.stringify([project.id, project.repositoryIdentity ?? null]));
  }
  return hash.digest("base64url");
}

const MAX_PATCH_FIELDS = 12;
const MAX_TRACKED_THREADS = 2048;

// A missing optional field cannot be represented by a JSON patch. Send the
// complete row when a key is removed or a broad change is cheaper to replace.
export function diffThreadShell(
  previous: OrchestrationThreadShell,
  next: OrchestrationThreadShell,
): OrchestrationThreadShellPatch | null {
  if (previous.id !== next.id) return null;
  const patch: Record<string, unknown> = {};
  let count = 0;
  for (const key of Object.keys(previous) as Array<keyof OrchestrationThreadShell>) {
    if (previous[key] !== undefined && next[key] === undefined) return null;
  }
  for (const key of Object.keys(next) as Array<keyof OrchestrationThreadShell>) {
    if (key === "id" || next[key] === undefined || Equal.equals(previous[key], next[key])) continue;
    if (++count > MAX_PATCH_FIELDS) return null;
    patch[key] = next[key];
  }
  return patch as OrchestrationThreadShellPatch;
}

// Diff the rows that survived coalescing, with a separate baseline per socket.
// A resumed subscription cannot assume it knows which rows the client holds.
export function applyShellDeltas<E, R>(
  stream: Stream.Stream<OrchestrationShellStreamItem, E, R>,
  enabled?: boolean,
): Stream.Stream<OrchestrationShellStreamItem, E, R> {
  if (!enabled) return stream;
  return Stream.suspend(() => {
    const sent = new Map<ThreadId, OrchestrationThreadShell>();
    const remember = (thread: OrchestrationThreadShell) => {
      sent.delete(thread.id);
      sent.set(thread.id, thread);
      if (sent.size > MAX_TRACKED_THREADS) sent.delete(sent.keys().next().value!);
    };
    return stream.pipe(
      Stream.map((item): OrchestrationShellStreamItem => {
        switch (item.kind) {
          case "snapshot":
            sent.clear();
            for (const row of item.snapshot.threads) remember(row);
            break;
          case "thread-removed":
            sent.delete(item.threadId);
            break;
          case "thread-upserted": {
            const previous = sent.get(item.thread.id);
            remember(item.thread);
            if (!previous) break;
            const patch = diffThreadShell(previous, item.thread);
            if (patch === null) break;
            // Optimistic commands still require a sequence even for no-op rows.
            return Object.keys(patch).length
              ? { kind: "thread.patched", sequence: item.sequence, threadId: item.thread.id, patch }
              : { kind: "cursor", sequence: item.sequence };
          }
        }
        return item;
      }),
    );
  });
}

export function shellWireMarkers(options: {
  readonly compactShell?: boolean;
  readonly compactIds?: boolean;
}) {
  return {
    ...(options.compactShell ? { compactShell: true as const } : {}),
    ...(options.compactIds ? { idTable: true as const } : {}),
  };
}

export function shellStreamForSubscriber<E, R>(
  stream: Stream.Stream<OrchestrationShellStreamItem, E, R>,
  options: {
    readonly compactShell?: boolean;
    readonly compactIds?: boolean;
    readonly acceptShellDeltas?: boolean;
  },
) {
  const deltas = applyShellDeltas(stream, options.acceptShellDeltas);
  if (!options.compactShell && !options.compactIds) return deltas;
  const markers = shellWireMarkers(options);
  return deltas.pipe(
    Stream.map((item): OrchestrationShellStreamItem => {
      if (item.kind === "snapshot") return { ...item, ...markers };
      if (
        options.compactShell &&
        (item.kind === "thread-upserted" || item.kind === "project-upserted")
      )
        return { ...item, compactShell: true };
      return item;
    }),
  );
}
