import type {
  EnvironmentId,
  OrchestrationShellSnapshot,
  OrchestrationThreadShell,
  ProjectId,
  ScopedProjectRef,
  ScopedThreadRef,
  TaskRelationship,
  ThreadId,
} from "@notcodex/contracts";
import { Atom } from "effect/unstable/reactivity";

import type { EnvironmentThreadShell } from "./models.ts";
import { scopeThreadShell } from "./models.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
  threadRefsEqual,
} from "./entities.ts";

const EMPTY_THREADS: ReadonlyArray<OrchestrationThreadShell> = Object.freeze([]);
const EMPTY_SCOPED_THREAD_REFS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const EMPTY_THREAD_INDEX: ReadonlyMap<ThreadId, OrchestrationThreadShell> = new Map();
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly presentationAtom?: (id: EnvironmentId) => Atom.Atom<{
    readonly connection: {
      readonly phase: import("../connection/presentation.ts").EnvironmentConnectionPhase;
    };
  } | null>;
  readonly relationshipsAtom?: (id: EnvironmentId) => Atom.Atom<readonly TaskRelationship[]>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationShellSnapshot | null>;
}) {
  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyArray<OrchestrationThreadShell> =>
        get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS,
    ).pipe(Atom.withLabel(`environment-threads:${environmentId}`)),
  );

  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyMap<ThreadId, OrchestrationThreadShell> => {
      const threads = get(environmentThreadsAtom(environmentId));
      if (threads.length === 0) {
        return EMPTY_THREAD_INDEX;
      }
      return new Map(threads.map((thread) => [thread.id, thread] as const));
    }).pipe(Atom.withLabel(`environment-thread-index:${environmentId}`)),
  );

  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ScopedThreadRef> = [];
    return Atom.make((get) => {
      const next = get(environmentThreadsAtom(environmentId)).map((thread) => ({
        environmentId,
        threadId: thread.id,
      }));
      if (threadRefsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`environment-thread-refs:${environmentId}`));
  });

  const environmentThreadRefsByProjectAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyMap<
      ProjectId,
      ReadonlyArray<ScopedThreadRef>
    > = EMPTY_THREAD_REFS_BY_PROJECT;
    return Atom.make((get) => {
      const grouped = new Map<ProjectId, ScopedThreadRef[]>();
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const refs = grouped.get(thread.projectId);
        const ref = { environmentId, threadId: thread.id };
        if (refs === undefined) {
          grouped.set(thread.projectId, [ref]);
        } else {
          refs.push(ref);
        }
      }
      if (grouped.size === 0) {
        previous = EMPTY_THREAD_REFS_BY_PROJECT;
        return previous;
      }
      const next = new Map<ProjectId, ReadonlyArray<ScopedThreadRef>>();
      for (const [projectId, refs] of grouped) {
        const previousRefs = previous.get(projectId);
        next.set(
          projectId,
          previousRefs !== undefined && threadRefsEqual(previousRefs, refs) ? previousRefs : refs,
        );
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-refs-by-project:${environmentId}`));
  });

  // A linked task can finish and the receiving user can then reopen its
  // thread. Only observe active state. A later turn is never ours to stop.
  const linkedActive = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      if (
        !input.presentationAtom ||
        get(input.presentationAtom(ref.environmentId))?.connection.phase !== "connected"
      )
        return false;
      const child = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId);
      return (
        !!child &&
        !child.archivedAt &&
        (child.session?.status === "running" ||
          child.session?.status === "starting" ||
          child.backgroundLiveness === "working")
      );
    });
  });
  // One subscription per parent environment. A server link works even if
  // this device has no connection to the destination. Never match bare IDs.
  const relationships = Atom.make((get) => {
    const activeChildren = new Map<string, Set<string>>();
    const parents = new Map<string, string | null>();
    const activity = new Map<string, "working" | "input">();
    if (input.relationshipsAtom)
      for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
        for (const edge of get(input.relationshipsAtom(environmentId))) {
          const parent = threadKey({ environmentId, threadId: edge.parentThreadId });
          if (edge.status === "input" || (edge.status === "working" && !activity.has(parent)))
            activity.set(parent, edge.status);
          if (!edge.childThreadId) continue;
          const child = threadKey({
            environmentId: edge.childEnvironmentId ?? environmentId,
            threadId: edge.childThreadId,
          });
          if (child === parent) continue;
          if (edge.childEnvironmentId && edge.status === "idle" && get(linkedActive(child))) {
            if (!activity.has(parent)) activity.set(parent, "working");
            const set = activeChildren.get(parent) ?? new Set<string>();
            set.add(child);
            activeChildren.set(parent, set);
          }
          // An ambiguous reverse link must not select an arbitrary parent.
          const previous = parents.get(child);
          parents.set(child, previous === undefined || previous === parent ? parent : null);
        }
      }
    return { parents, activity, activeChildren };
  }).pipe(Atom.withLabel("task-relationships"));

  // Linking summaries through full shells would create a cycle for a
  // parent that is itself delegated. Only a rename or removal matters here.
  const parentTitle = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const source = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId);
      return source && !source.archivedAt ? source.title : undefined;
    });
  });

  const threadShellAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previousParent: string | null = null;
    let previousSource: OrchestrationThreadShell | null = null;
    let previousValue: EnvironmentThreadShell | null = null;
    return Atom.make((get) => {
      const source = get(environmentThreadIndexAtom(ref.environmentId)).get(ref.threadId) ?? null;
      const index = get(relationships);
      const parent = source && !source.archivedAt ? (index.parents.get(key) ?? null) : null;
      const title = parent ? get(parentTitle(parent)) : undefined;
      const activity = source && !source.archivedAt ? index.activity.get(key) : undefined;
      const active = source && !source.archivedAt ? index.activeChildren.get(key) : undefined;
      const previousActive = previousValue?.activeLinkedChildren;
      const sameActive =
        active === previousActive ||
        (active &&
          previousActive &&
          active.size === previousActive.size &&
          [...active].every((k) => previousActive.has(k)));
      if (
        sameActive &&
        source === previousSource &&
        previousParent === parent &&
        previousValue?.taskParent?.title === title &&
        previousValue?.delegatedActivity === activity
      )
        return previousValue;
      previousSource = source;
      previousParent = parent;
      previousValue =
        source === null
          ? null
          : {
              ...scopeThreadShell(ref.environmentId, source),
              ...(active
                ? { activeLinkedChildren: sameActive && previousActive ? previousActive : active }
                : {}),
              ...(parent && title ? { taskParent: { ...parseThreadKey(parent), title } } : {}),
              ...(activity ? { delegatedActivity: activity } : {}),
            };
      return previousValue;
    }).pipe(Atom.withLabel(`environment-thread-shell:${key}`));
  });

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    let previous: ReadonlyArray<EnvironmentThreadShell> = [];
    return Atom.make((get) => {
      const next: EnvironmentThreadShell[] = [];
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        const refs =
          get(environmentThreadRefsByProjectAtom(projectRef.environmentId)).get(
            projectRef.projectId,
          ) ?? EMPTY_SCOPED_THREAD_REFS;
        for (const ref of refs) {
          const key = threadKey(ref);
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          const thread = get(threadShellAtomFamily(key));
          if (thread !== null) {
            next.push(thread);
          }
        }
      }
      if (arrayElementsEqual(previous, next)) {
        return previous;
      }
      previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-thread-shells-for-projects:${key}`));
  });

  const sideChatsFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous = EMPTY_THREADS;
    return Atom.make((get) => {
      const next = get(environmentThreadsAtom(ref.environmentId)).filter(
        (thread) => thread.sideChatOf?.threadId === ref.threadId && thread.archivedAt === null,
      );
      if (!arrayElementsEqual(previous, next)) previous = next;
      return previous;
    }).pipe(Atom.withLabel(`environment-side-chats:${key}`));
  });

  let previousThreadRefs: ReadonlyArray<ScopedThreadRef> = [];
  const threadRefsAtom = Atom.make((get) => {
    const refs: ScopedThreadRef[] = [];
    for (const environmentId of get(input.catalogValueAtom).entries.keys()) {
      refs.push(...get(environmentThreadRefsAtom(environmentId)));
    }
    if (threadRefsEqual(previousThreadRefs, refs)) {
      return previousThreadRefs;
    }
    previousThreadRefs = refs;
    return refs;
  }).pipe(Atom.withLabel("environment-thread-refs"));

  let previousThreadShells: ReadonlyArray<EnvironmentThreadShell> = [];
  const threadShellsAtom = Atom.make((get) => {
    const next = get(threadRefsAtom).flatMap((ref) => {
      const thread = get(threadShellAtomFamily(threadKey(ref)));
      return thread === null ? [] : [thread];
    });
    if (arrayElementsEqual(previousThreadShells, next)) {
      return previousThreadShells;
    }
    previousThreadShells = next;
    return previousThreadShells;
  }).pipe(Atom.withLabel("environment-thread-shell-list"));

  return {
    environmentThreadsAtom,
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom,
    threadRefsAtom,
    threadShellsAtom,
    sideChatsAtom: (ref: ScopedThreadRef) => sideChatsFamily(threadKey(ref)),
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
  };
}
