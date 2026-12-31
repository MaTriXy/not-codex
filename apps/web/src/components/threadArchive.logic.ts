import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import type { SidebarThreadSummary } from "../types";

type ArchiveThread = Pick<SidebarThreadSummary, "environmentId" | "id" | "sideChatOf">;
type ArchiveWorkState = Pick<
  SidebarThreadSummary,
  "session" | "hasPendingApprovals" | "hasPendingUserInput"
>;

export function isThreadRunning(thread: Pick<SidebarThreadSummary, "session">): boolean {
  return thread.session?.status === "running" && thread.session.activeTurnId != null;
}

/** Also true while an agent starts, before it has a turn that could be stopped. */
export function isAgentBusy(thread: Pick<SidebarThreadSummary, "session">): boolean {
  const { session } = thread;
  return (
    session?.status === "starting" || session?.status === "running" || session?.activeTurnId != null
  );
}

/** Whether the server leaves this side chat in the list when its parent is archived. */
export function isSideChatBusy(thread: ArchiveWorkState): boolean {
  return isAgentBusy(thread) || thread.hasPendingApprovals || thread.hasPendingUserInput;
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

export interface ArchiveBatchResult<T> {
  readonly archivedKeys: ReadonlySet<string>;
  /** Archived by their own command, which takes their idle side chats along. */
  readonly sentKeys: ReadonlySet<string>;
  /** Left alone because an agent still works in them. */
  readonly kept: readonly T[];
  readonly failed: readonly T[];
  /** First failure worth showing; null when every failure was an interruption. */
  readonly firstError: unknown;
}

/**
 * Archives one thread at a time and carries on after a failure: the server may
 * refuse any of them, for example while delegated tasks run.
 *
 * Parents go before their side chats. A parent takes its idle side chats with
 * it, so those are not sent again (the server refuses to archive twice); see
 * withKeptSideChats for the busy ones. A busy thread is never sent: archiving it
 * by itself would stop its agent. The open conversation goes last, so the view it
 * leaves behind changes once, at the end.
 */
export async function archiveThreadBatch<T extends ArchiveThread>(input: {
  readonly threads: readonly T[];
  readonly openThreadKey: string | null;
  readonly isBusy: (thread: T) => boolean;
  readonly archive: (thread: T) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<ArchiveBatchResult<T>> {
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
  const sentKeys = new Set<string>();
  const kept: T[] = [];
  const failed: T[] = [];
  let firstError: unknown = null;
  for (const thread of ordered) {
    const parentKey = parentKeyOf(thread);
    if (parentKey !== null && sentKeys.has(parentKey)) {
      archivedKeys.add(keyOf(thread));
      continue;
    }
    if (input.isBusy(thread)) {
      kept.push(thread);
      continue;
    }
    const result = await input.archive(thread);
    if (result._tag === "Success") {
      sentKeys.add(keyOf(thread));
      archivedKeys.add(keyOf(thread));
      continue;
    }
    failed.push(thread);
    if (firstError === null && !isAtomCommandInterrupted(result)) {
      firstError = squashAtomCommandFailure(result);
    }
  }
  return { archivedKeys, sentKeys, kept, failed, firstError };
}

/**
 * Corrects a batch with the side chats that did not leave with their archived
 * parents, also those that were not in the batch themselves.
 *
 * The server decides that, and also counts work this client cannot see, such as
 * a waiting message. So a side chat that looks idle gets a moment to leave.
 */
export async function withKeptSideChats<T extends ArchiveThread & ArchiveWorkState>(
  batch: ArchiveBatchResult<T>,
  input: {
    /** Every listed thread before the archive. */
    readonly known: readonly T[];
    /** The thread as it is now, or null once it left the list. */
    readonly read: (thread: ArchiveThread) => T | null;
    readonly subscribe: (onChange: () => void) => () => void;
    readonly timeoutMs?: number;
  },
): Promise<ArchiveBatchResult<T>> {
  const { read } = input;
  const { sentKeys } = batch;
  const candidates = input.known.filter((thread) => {
    const parentKey = parentKeyOf(thread);
    return parentKey !== null && sentKeys.has(parentKey);
  });
  const mayStillLeave = () =>
    candidates.some((candidate) => {
      const thread = read(candidate);
      return thread !== null && !isSideChatBusy(thread);
    });
  if (mayStillLeave()) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const timer = setTimeout(finish, input.timeoutMs ?? 2_000);
      const unsubscribe = input.subscribe(() => {
        if (!mayStillLeave()) finish();
      });
    });
  }
  // Each parent was listed when it was archived.
  const parentByKey = new Map(input.known.map((thread) => [keyOf(thread), thread] as const));
  const kept = candidates.flatMap((candidate) => {
    const thread = read(candidate);
    if (thread === null) return [];
    if (isSideChatBusy(thread)) return [thread];
    // While the parent is still listed too, this client is only behind.
    const parent = parentByKey.get(parentKeyOf(candidate)!);
    return parent && read(parent) !== null ? [] : [thread];
  });
  const keptKeys = new Set(kept.map(keyOf));
  return {
    ...batch,
    archivedKeys: new Set([...batch.archivedKeys].filter((key) => !keptKeys.has(key))),
    kept: [...batch.kept.map((thread) => read(thread) ?? thread), ...kept],
  };
}

const MAX_NAMED_THREADS = 3;

function nameThreads(threads: readonly { readonly title: string }[]): string {
  const named = threads.slice(0, MAX_NAMED_THREADS).map(({ title }) => `“${title}”`);
  const more = threads.length - named.length;
  return more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
}

/**
 * Names the threads that stayed and says why. Null when everything was archived:
 * the rows leaving the list say so already.
 */
export function archiveLeftoverMessage<T extends ArchiveWorkState & { readonly title: string }>(
  result: Pick<ArchiveBatchResult<T>, "archivedKeys" | "kept" | "failed" | "firstError">,
): { readonly title: string; readonly description: string } | null {
  const { kept, failed } = result;
  const left = kept.length + failed.length;
  if (left === 0) return null;
  const approval = kept.filter((thread) => thread.hasPendingApprovals);
  const input = kept.filter((thread) => !thread.hasPendingApprovals && thread.hasPendingUserInput);
  const working = kept.filter(
    (thread) => !thread.hasPendingApprovals && !thread.hasPendingUserInput,
  );
  const reason =
    result.firstError instanceof Error ? result.firstError.message : "An error occurred.";
  const archived = result.archivedKeys.size;
  return {
    title:
      archived === 0
        ? `Failed to archive ${countThreads(left)}`
        : `Archived ${archived} of ${countThreads(archived + left)}`,
    description: [
      working.length > 0 ? `Still working: ${nameThreads(working)}.` : null,
      approval.length > 0 ? `Waiting for your approval: ${nameThreads(approval)}.` : null,
      input.length > 0 ? `Waiting for your answer: ${nameThreads(input)}.` : null,
      failed.length > 0 ? `Not archived: ${nameThreads(failed)}. ${reason}` : null,
    ]
      .filter((line) => line !== null)
      .join(" "),
  };
}

export function countThreads(count: number, qualifier = ""): string {
  return `${count} ${qualifier}thread${count === 1 ? "" : "s"}`;
}
