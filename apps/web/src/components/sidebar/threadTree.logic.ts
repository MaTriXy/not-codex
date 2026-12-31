import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import type { ScopedThreadRef } from "@notcodex/contracts";
import type { SidebarThreadSummary } from "../../types";
import type { SidebarV2Status } from "../Sidebar.logic";

/** Deeper descendants keep their place in the family but stop indenting here. */
export const THREAD_TREE_MAX_DEPTH = 3;

export type ThreadTreeStatus = Exclude<SidebarV2Status, "ready"> | "woke" | "done";

// Most urgent first: a folded family can only show one status.
const STATUS_PRIORITY: readonly ThreadTreeStatus[] = [
  "approval",
  "input",
  "failed",
  "woke",
  "done",
  "working",
  "monitoring",
];

function moreUrgent(
  left: ThreadTreeStatus | null,
  right: ThreadTreeStatus | null,
): ThreadTreeStatus | null {
  if (left === null) return right;
  if (right === null) return left;
  return STATUS_PRIORITY.indexOf(right) < STATUS_PRIORITY.indexOf(left) ? right : left;
}

export function isBlockedOnUser(status: ThreadTreeStatus | null): boolean {
  return status === "approval" || status === "input" || status === "failed";
}

/** The thread this one was started from, as a side chat or a delegated task. */
export function threadParentRef(
  thread: Pick<SidebarThreadSummary, "environmentId" | "sideChatOf" | "taskParent">,
): ScopedThreadRef | null {
  if (thread.sideChatOf) return scopeThreadRef(thread.environmentId, thread.sideChatOf.threadId);
  return thread.taskParent
    ? scopeThreadRef(thread.taskParent.environmentId, thread.taskParent.threadId)
    : null;
}

export interface ThreadTreeRow<T> {
  readonly thread: T;
  readonly key: string;
  /** The parent this row is nested under; null for a top-level row. */
  readonly parentKey: string | null;
  readonly depth: number;
  /** Bit n is set when the line at depth n carries on below this row. */
  readonly rails: number;
  /** Every descendant in this section, folded or not. */
  readonly childCount: number;
  readonly collapsed: boolean;
  /** Most urgent status among the descendants folded into this row. */
  readonly hiddenStatus: ThreadTreeStatus | null;
}

type TreeThread = Pick<SidebarThreadSummary, "environmentId" | "id" | "sideChatOf" | "taskParent">;

/**
 * Orders one sidebar section as families: every parent is followed by its
 * children, and both keep the section's own order among their siblings.
 *
 * A thread whose parent is not in `threads` stays at the top level. A loop of
 * parents is opened at its first member, so no thread is ever lost. The open
 * thread stays visible inside a folded family, as it does in a folded shelf.
 */
export function arrangeThreadTree<T extends TreeThread>(input: {
  readonly threads: readonly T[];
  readonly collapsedByKey: Readonly<Record<string, boolean>>;
  readonly openThreadKey: string | null;
  /** Only asked for folded threads. */
  readonly statusOf: (thread: T, key: string) => ThreadTreeStatus | null;
  readonly maxDepth?: number;
}): ThreadTreeRow<T>[] {
  const { threads, collapsedByKey, openThreadKey, statusOf } = input;
  const maxDepth = input.maxDepth ?? THREAD_TREE_MAX_DEPTH;
  const keys = threads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const indexByKey = new Map(keys.map((key, index) => [key, index] as const));
  const parents = threads.map((thread, index) => {
    const parent = threadParentRef(thread);
    const parentIndex = parent ? indexByKey.get(scopedThreadKey(parent)) : undefined;
    return parentIndex === undefined || parentIndex === index ? -1 : parentIndex;
  });

  // Each walk stops where an earlier one has been, so this stays linear.
  const walkedBy = threads.map(() => -1);
  for (let start = 0; start < threads.length; start++) {
    let current = start;
    while (current !== -1 && walkedBy[current] === -1) {
      walkedBy[current] = start;
      current = parents[current]!;
    }
    if (current === -1 || walkedBy[current] !== start) continue;
    let first = current;
    for (let member = parents[current]!; member !== current; member = parents[member]!) {
      first = Math.min(first, member);
    }
    parents[first] = -1;
  }

  const children = threads.map((): number[] => []);
  const pending: number[] = [];
  for (let index = threads.length - 1; index >= 0; index--) {
    const parent = parents[index]!;
    // Reversed, because both lists are consumed from the end.
    if (parent === -1) pending.push(index);
    else children[parent]!.push(index);
  }

  const onOpenPath = new Set<number>();
  for (
    let index = openThreadKey === null ? -1 : (indexByKey.get(openThreadKey) ?? -1);
    index !== -1;
    index = parents[index]!
  ) {
    onOpenPath.add(index);
  }

  const order: number[] = [];
  const depth = threads.map(() => 0);
  const hidden = threads.map(() => false);
  const collapsed = keys.map(
    (key, index) => children[index]!.length > 0 && collapsedByKey[key] === true,
  );
  while (pending.length > 0) {
    const index = pending.pop()!;
    order.push(index);
    const parent = parents[index]!;
    if (parent !== -1) {
      depth[index] = Math.min(depth[parent]! + 1, maxDepth);
      hidden[index] = hidden[parent]! || (collapsed[parent]! && !onOpenPath.has(index));
    }
    for (const child of children[index]!) pending.push(child);
  }

  // Backwards: children come before their parent, and a line is known to carry
  // on once the next row at its depth has been seen.
  const childCount = threads.map(() => 0);
  const hiddenStatus = threads.map((): ThreadTreeStatus | null => null);
  const rows: ThreadTreeRow<T>[] = [];
  let openRails = 0;
  for (let position = order.length - 1; position >= 0; position--) {
    const index = order[position]!;
    const parent = parents[index]!;
    if (parent !== -1) childCount[parent]! += childCount[index]! + 1;
    if (hidden[index]) {
      hiddenStatus[parent] = moreUrgent(
        hiddenStatus[parent]!,
        moreUrgent(hiddenStatus[index]!, statusOf(threads[index]!, keys[index]!)),
      );
      continue;
    }
    const bit = 1 << depth[index]!;
    rows.push({
      thread: threads[index]!,
      key: keys[index]!,
      parentKey: parent === -1 ? null : keys[parent]!,
      depth: depth[index]!,
      rails: depth[index] === 0 ? 0 : openRails & ((bit << 1) - 1),
      childCount: childCount[index]!,
      collapsed: collapsed[index]!,
      hiddenStatus: hiddenStatus[index]!,
    });
    openRails = depth[index] === 0 ? 0 : (openRails & (bit - 1)) | bit;
  }
  return rows.toReversed();
}

/** The open thread's row shown by itself, away from the family it belongs to. */
function detachRow<T>(row: ThreadTreeRow<T>): ThreadTreeRow<T> {
  return {
    ...row,
    parentKey: null,
    depth: 0,
    rails: 0,
    childCount: 0,
    collapsed: false,
    hiddenStatus: null,
  };
}

/**
 * The first `limit` rows, plus the open thread when it lies beyond them: it
 * must never hide behind "Show more" or a folded shelf.
 */
export function pageThreadTree<T>(
  rows: readonly ThreadTreeRow<T>[],
  limit: number,
  openThreadKey: string | null,
): readonly ThreadTreeRow<T>[] {
  if (rows.length <= limit) return rows;
  const page = rows.slice(0, limit);
  const openRow =
    openThreadKey === null ? undefined : rows.slice(limit).find((row) => row.key === openThreadKey);
  if (openRow) page.push(detachRow(openRow));
  return page;
}

/**
 * The siblings among `keys` in their new order after a drop, or null when the
 * drop changes nothing. A family moves as one, so a drop on somebody's child
 * counts as a drop on the ancestor beside the dragged row.
 */
export function reorderTreeSiblings(input: {
  readonly rows: readonly Pick<ThreadTreeRow<unknown>, "key" | "parentKey">[];
  readonly reorderableKeys: ReadonlySet<string>;
  readonly activeKey: string;
  readonly overKey: string;
}): readonly string[] | null {
  const { rows, reorderableKeys, activeKey, overKey } = input;
  const parentByKey = new Map(rows.map((row) => [row.key, row.parentKey] as const));
  const parentKey = parentByKey.get(activeKey);
  if (parentKey === undefined) return null;
  const siblings = rows
    .filter((row) => row.parentKey === parentKey && reorderableKeys.has(row.key))
    .map((row) => row.key);
  let target: string | null | undefined = overKey;
  while (target != null && parentByKey.get(target) !== parentKey) target = parentByKey.get(target);
  const from = siblings.indexOf(activeKey);
  const to = target == null ? -1 : siblings.indexOf(target);
  if (from === -1 || to === -1 || from === to) return null;
  siblings.splice(from, 1);
  siblings.splice(to, 0, activeKey);
  return siblings;
}

export interface ThreadTreeNode<R> {
  readonly row: R;
  readonly children: readonly ThreadTreeNode<R>[];
}

/** The rows again as families, for a section whose families move as one block. */
export function nestThreadTree<R extends Pick<ThreadTreeRow<unknown>, "key" | "parentKey">>(
  rows: readonly R[],
): readonly ThreadTreeNode<R>[] {
  const roots: ThreadTreeNode<R>[] = [];
  const childrenByKey = new Map<string, ThreadTreeNode<R>[]>();
  for (const row of rows) {
    const node = { row, children: [] as ThreadTreeNode<R>[] };
    childrenByKey.set(row.key, node.children);
    // Rows list a parent before its children.
    ((row.parentKey === null ? undefined : childrenByKey.get(row.parentKey)) ?? roots).push(node);
  }
  return roots;
}

/**
 * The sibling whose place a dragged family takes. A family can be taller than the
 * room it has to travel, so its leading edge decides instead of its center: the
 * top on the way up, the bottom on the way down. It passes a sibling when that
 * edge crosses the sibling's middle, which for equal rows is half a row.
 */
export function familyDropKey(input: {
  readonly activeKey: string;
  /** In list order, with the dragged family at the place it came from. */
  readonly siblings: readonly {
    readonly key: string;
    readonly top: number;
    readonly height: number;
  }[];
  readonly dragTop: number;
}): string {
  const { activeKey, siblings, dragTop } = input;
  const home = siblings.findIndex(({ key }) => key === activeKey);
  if (home === -1) return activeKey;
  const { top, height } = siblings[home]!;
  const step = dragTop < top ? -1 : 1;
  const edge = step === -1 ? dragTop : dragTop + height;
  let target = activeKey;
  for (let index = home + step; index >= 0 && index < siblings.length; index += step) {
    const sibling = siblings[index]!;
    const middle = sibling.top + sibling.height / 2;
    if (step === -1 ? middle < edge : middle > edge) break;
    target = sibling.key;
  }
  return target;
}
