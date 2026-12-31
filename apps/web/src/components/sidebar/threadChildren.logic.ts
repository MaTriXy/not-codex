import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@notcodex/client-runtime/state/models";
import type { ScopedThreadRef } from "@notcodex/contracts/environment";
import type { ContextMenuItem } from "@notcodex/contracts/ipc";
import { isProviderNativeSubagentThread } from "@notcodex/contracts/orchestrationV2";

/** Deeper descendants keep their place in the family but stop indenting here. */
const THREAD_CHILDREN_MAX_DEPTH = 3;

export type ThreadChildKind = "side-chat" | "task";

export interface ThreadChild {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly kind: ThreadChildKind;
  /**
   * Whether the family lists it. The server drops a finished subagent from the thread list, and
   * the parent's details keep it, so a task counts only while it works or needs the user.
   */
  readonly listed: boolean;
}

type ChildThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "createdAt"
  | "archivedAt"
  | "lineage"
  | "delegatedFrom"
  | "settledOverride"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "runtime"
  | "source"
>;

export type ThreadChildrenByParent = ReadonlyMap<string, ReadonlyArray<ThreadChild>>;

const NO_CHILDREN: ThreadChildrenByParent = new Map();

const keyOf = (thread: Pick<ChildThread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** Whether the sidebar shows the thread under another one instead of in the list. */
export const isSideChat = (thread: Pick<ChildThread, "lineage">) =>
  thread.lineage.sideChat === true;

/** Children under each parent's key, oldest first. */
export function groupThreadChildren(
  threads: ReadonlyArray<ChildThread>,
  isDelegatedUnderParent: (ref: ScopedThreadRef) => boolean,
): ThreadChildrenByParent {
  let byParent: Map<string, Array<ThreadChild & { readonly createdAt: string }>> | undefined;
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const { lineage } = thread;
    const sideChat = lineage.sideChat === true;
    let parent: ScopedThreadRef | null = null;
    if (sideChat || lineage.relationshipToParent === "subagent") {
      if (lineage.parentThreadId !== null) {
        parent = scopeThreadRef(thread.environmentId, lineage.parentThreadId);
      }
    } else if (thread.delegatedFrom != null && isDelegatedUnderParent(ref)) {
      parent = thread.delegatedFrom;
    }
    if (parent === null) continue;
    byParent ??= new Map();
    const parentKey = scopedThreadKey(parent);
    const child = {
      key: scopedThreadKey(ref),
      ref,
      kind: sideChat ? ("side-chat" as const) : ("task" as const),
      listed:
        thread.settledOverride !== "settled" &&
        (sideChat ||
          (!isProviderNativeSubagentThread(thread.source) &&
            (thread.hasPendingApprovals ||
              thread.hasPendingUserInput ||
              threadRuntimeIsActive(thread.runtime)))),
      createdAt: thread.createdAt,
    };
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(child);
    else byParent.set(parentKey, [child]);
  }
  if (byParent === undefined) return NO_CHILDREN;
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }
  return byParent;
}

/** Whether both hold the same children, so a list that only got newer times renders nothing. */
export function sameThreadChildren(
  left: ThreadChildrenByParent,
  right: ThreadChildrenByParent,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [parentKey, children] of left) {
    const others = right.get(parentKey);
    if (others?.length !== children.length) return false;
    if (
      children.some((child, index) => {
        const other = others[index]!;
        return child.key !== other.key || child.listed !== other.listed;
      })
    ) {
      return false;
    }
  }
  return true;
}

export interface ThreadFamilyRow extends ThreadChild {
  /** The row it sits under: its parent, or the nearest ancestor the family lists. */
  readonly parentKey: string;
  /** 1 for a child of the thread that owns the family. */
  readonly depth: number;
}

/**
 * Every descendant of a thread as rows, each parent followed by its children. The open thread is
 * always there, also when it finished. A child of a thread that is not listed takes its place.
 */
export function arrangeThreadFamily(
  rootKey: string,
  byParent: ThreadChildrenByParent,
  openThreadKey: string | null,
): ReadonlyArray<ThreadFamilyRow> {
  const rows: ThreadFamilyRow[] = [];
  // A loop of parents must not hang the sidebar.
  const seen = new Set([rootKey]);
  const visit = (parentKey: string, rowParentKey: string, depth: number) => {
    for (const child of byParent.get(parentKey) ?? []) {
      if (seen.has(child.key)) continue;
      seen.add(child.key);
      const shown = child.listed || child.key === openThreadKey;
      if (shown) {
        rows.push({
          ...child,
          parentKey: rowParentKey,
          depth: Math.min(depth, THREAD_CHILDREN_MAX_DEPTH),
        });
      }
      visit(child.key, shown ? child.key : rowParentKey, shown ? depth + 1 : depth);
    }
  };
  visit(rootKey, rootKey, 1);
  return rows;
}

/**
 * The threads a sidebar search looks through: the rows of the list, and the side chats that show
 * under them. A side chat has no row of its own there.
 */
export function withSideChats<T extends ChildThread>(
  listed: ReadonlyArray<T>,
  threads: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const byParent = groupThreadChildren(threads, () => false);
  if (byParent.size === 0) return listed;
  const listedKeys = new Set(listed.map(keyOf));
  const sideChatKeys = new Set(
    listed.flatMap((thread) =>
      arrangeThreadFamily(keyOf(thread), byParent, null).flatMap(({ key, kind }) =>
        kind === "side-chat" && !listedKeys.has(key) ? [key] : [],
      ),
    ),
  );
  return sideChatKeys.size === 0
    ? listed
    : [...listed, ...threads.filter((thread) => sideChatKeys.has(keyOf(thread)))];
}

const NO_ROW_ACTIONS: ReadonlySet<string> = new Set([
  "pin",
  "unpin",
  "snooze",
  "unsnooze",
  "group",
  "groups",
  "ungroup",
  "rename",
]);

/** A child stays under its parent, so the actions that place or edit a list row do nothing for it. */
export function withoutRowActions<Id extends string>(
  items: ReadonlyArray<ContextMenuItem<Id>>,
): ReadonlyArray<ContextMenuItem<Id>> {
  let separates = false;
  return items.flatMap((item) => {
    separates ||= item.separatorBefore === true;
    if (NO_ROW_ACTIONS.has(item.id)) return [];
    const kept = separates ? { ...item, separatorBefore: true } : item;
    separates = false;
    return [kept];
  });
}

// Most urgent first: a folded family can only show one status.
const STATUS_PRIORITY = [
  "approval",
  "input",
  "action",
  "request",
  "failed",
  "woke",
  "done",
  "working",
  "waiting",
  "connection",
] as const;

/** The status a folded family shows for the rows it hides. */
export function mostUrgentStatus<T extends { readonly icon: (typeof STATUS_PRIORITY)[number] }>(
  statuses: ReadonlyArray<T | null>,
): T | null {
  let best: T | null = null;
  for (const status of statuses) {
    if (status === null) continue;
    if (
      best === null ||
      STATUS_PRIORITY.indexOf(status.icon) < STATUS_PRIORITY.indexOf(best.icon)
    ) {
      best = status;
    }
  }
  return best;
}
