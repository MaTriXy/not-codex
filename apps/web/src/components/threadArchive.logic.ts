import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import type { SidebarThreadSummary } from "../types";

type ArchiveThread = Pick<SidebarThreadSummary, "environmentId" | "id" | "sideChatOf">;

export function isThreadRunning(thread: Pick<SidebarThreadSummary, "session">): boolean {
  return thread.session?.status === "running" && thread.session.activeTurnId != null;
}

const keyOf = (thread: ArchiveThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
const parentKeyOf = (thread: ArchiveThread) =>
  thread.sideChatOf
    ? scopedThreadKey(scopeThreadRef(thread.environmentId, thread.sideChatOf.threadId))
    : null;

/** The archived threads plus their side chats, which the server archives with them. */
export function archiveFamilyKeys(
  threads: readonly ArchiveThread[],
  known: Iterable<ArchiveThread>,
): ReadonlySet<string> {
  const targets = new Set(threads.map(keyOf));
  const family = new Set(targets);
  for (const thread of known) {
    const parentKey = parentKeyOf(thread);
    if (parentKey !== null && targets.has(parentKey)) family.add(keyOf(thread));
  }
  return family;
}

export interface ArchiveBatchResult {
  readonly archivedKeys: ReadonlySet<string>;
  readonly failedCount: number;
  /** First failure worth showing; null when every failure was an interruption. */
  readonly firstError: unknown;
}

/**
 * Archives one thread at a time and carries on after a failure: the server may
 * refuse any of them, for example while delegated tasks run.
 *
 * Parents go before their side chats. A parent takes its idle side chats with
 * it, so those are not sent again (the server refuses to archive twice), while
 * a running one stays behind and is tried by itself. The open conversation goes
 * last, so the view it leaves behind changes once, at the end.
 */
export async function archiveThreadBatch<T extends ArchiveThread>(input: {
  readonly threads: readonly T[];
  readonly openThreadKey: string | null;
  readonly isRunning: (thread: T) => boolean;
  readonly archive: (thread: T) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<ArchiveBatchResult> {
  const batchKeys = new Set(input.threads.map(keyOf));
  const roots: T[] = [];
  const childrenByParent = new Map<string, T[]>();
  for (const thread of input.threads) {
    const parentKey = parentKeyOf(thread);
    if (parentKey === null || !batchKeys.has(parentKey)) {
      roots.push(thread);
      continue;
    }
    const siblings = childrenByParent.get(parentKey);
    if (siblings) siblings.push(thread);
    else childrenByParent.set(parentKey, [thread]);
  }
  const familyOf = (thread: T): T[] => [
    thread,
    ...(childrenByParent.get(keyOf(thread)) ?? []).flatMap(familyOf),
  ];
  const families = roots.map(familyOf);
  const holdsOpenThread = (family: readonly T[]) =>
    family.some((thread) => keyOf(thread) === input.openThreadKey);
  const ordered = [
    ...families.filter((family) => !holdsOpenThread(family)),
    ...families.filter(holdsOpenThread),
  ].flat();

  const archivedKeys = new Set<string>();
  // Only a thread archived by its own command takes its side chats along.
  const sentKeys = new Set<string>();
  let failedCount = 0;
  let firstError: unknown = null;
  for (const thread of ordered) {
    const parentKey = parentKeyOf(thread);
    if (parentKey !== null && sentKeys.has(parentKey) && !input.isRunning(thread)) {
      archivedKeys.add(keyOf(thread));
      continue;
    }
    const result = await input.archive(thread);
    if (result._tag === "Success") {
      sentKeys.add(keyOf(thread));
      archivedKeys.add(keyOf(thread));
      continue;
    }
    failedCount += 1;
    if (firstError === null && !isAtomCommandInterrupted(result)) {
      firstError = squashAtomCommandFailure(result);
    }
  }
  return { archivedKeys, failedCount, firstError };
}

/** Null when everything was archived: the rows leaving the list say so already. */
export function archiveBatchFailureMessage(
  result: ArchiveBatchResult,
): { readonly title: string; readonly description: string } | null {
  if (result.failedCount === 0) return null;
  const total = result.archivedKeys.size + result.failedCount;
  const reason =
    result.firstError instanceof Error ? result.firstError.message : "An error occurred.";
  return result.archivedKeys.size === 0
    ? { title: `Failed to archive ${countThreads(total)}`, description: reason }
    : {
        title: `Archived ${result.archivedKeys.size} of ${countThreads(total)}`,
        description: `${result.failedCount} couldn't be archived. ${reason}`,
      };
}

export function countThreads(count: number, qualifier = ""): string {
  return `${count} ${qualifier}thread${count === 1 ? "" : "s"}`;
}
