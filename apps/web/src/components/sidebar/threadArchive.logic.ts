import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import { thrownErrorMessage } from "@notcodex/client-runtime/errors";
import { formatConjunctionList } from "@notcodex/client-runtime/list-format";
import { threadRuntimeCanArchive } from "@notcodex/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { SidebarThreadSummary } from "../../types";

type ArchiveThread = Pick<
  SidebarThreadSummary,
  | "environmentId"
  | "id"
  | "title"
  | "runtime"
  | "lineage"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
>;

type KeptReason = "working" | "approval" | "answer";

/** A thread left alone because something in it still runs or waits for the user. */
export interface KeptThread {
  readonly title: string;
  readonly reason: KeptReason;
  /** The side chat or task that holds it, or null when it is the thread itself. */
  readonly heldBy: string | null;
}

export interface ArchiveBatchResult {
  readonly archived: number;
  readonly kept: ReadonlyArray<KeptThread>;
  readonly failed: ReadonlyArray<{ readonly title: string }>;
  /** The first failure worth showing, or null when every failure was an interruption. */
  readonly firstError: unknown;
}

const keyOf = (thread: Pick<ArchiveThread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** Whether an archive of these threads also takes side chats along. */
export function hasSideChats(
  threads: ReadonlyArray<Pick<ArchiveThread, "environmentId" | "id">>,
  known: ReadonlyArray<Pick<ArchiveThread, "environmentId" | "lineage">>,
): boolean {
  const keys = new Set(threads.map(keyOf));
  return known.some(
    ({ environmentId, lineage }) =>
      lineage.sideChat === true &&
      lineage.parentThreadId !== null &&
      keys.has(keyOf({ environmentId, id: lineage.parentThreadId })),
  );
}

/** The threads that the sidebar's Settled section lists. */
export function listArchivableSettled<
  T extends Pick<SidebarThreadSummary, "archivedAt" | "pinnedAt" | "settledOverride">,
>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  return threads.filter(
    (thread) =>
      thread.settledOverride === "settled" && thread.pinnedAt == null && thread.archivedAt === null,
  );
}

function busyReason(thread: ArchiveThread): KeptReason | null {
  if (thread.hasPendingApprovals) return "approval";
  if (thread.hasPendingUserInput) return "answer";
  return threadRuntimeCanArchive(thread.runtime) ? null : "working";
}

/**
 * Why a thread must stay, or null when it may go. An archive takes the side chats along and stops
 * them, so a busy side chat or task keeps the whole family.
 */
function keptThread(thread: ArchiveThread, known: ReadonlyArray<ArchiveThread>): KeptThread | null {
  const family = [thread];
  const seen = new Set([keyOf(thread)]);
  for (const member of family) {
    const reason = busyReason(member);
    if (reason !== null) {
      return {
        title: thread.title,
        reason,
        heldBy: member === thread ? null : member.title,
      };
    }
    for (const candidate of known) {
      if (
        candidate.environmentId === member.environmentId &&
        candidate.lineage.parentThreadId === member.id &&
        (candidate.lineage.sideChat === true ||
          candidate.lineage.relationshipToParent === "subagent") &&
        !seen.has(keyOf(candidate))
      ) {
        seen.add(keyOf(candidate));
        family.push(candidate);
      }
    }
  }
  return null;
}

/**
 * Archives one thread at a time and carries on after a failure, as the server may refuse any of
 * them. Each thread is read again first: it can start to work while others are archived. The open
 * thread goes last, so the view changes once, at the end.
 */
export async function archiveThreadBatch<T extends ArchiveThread>(input: {
  readonly threads: ReadonlyArray<T>;
  readonly openThreadKey: string | null;
  /** The thread as it is now, or null when it left the list or no longer belongs in the batch. */
  readonly read: (thread: T) => T | null;
  readonly readKnown: () => ReadonlyArray<ArchiveThread>;
  readonly archive: (
    thread: T,
    onArchived: () => void,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}): Promise<ArchiveBatchResult> {
  const isOpen = (thread: T) => keyOf(thread) === input.openThreadKey;
  const kept: KeptThread[] = [];
  const failed: T[] = [];
  let archived = 0;
  let firstError: unknown = null;
  for (const target of [
    ...input.threads.filter((thread) => !isOpen(thread)),
    ...input.threads.filter(isOpen),
  ]) {
    const thread = input.read(target);
    if (thread === null) continue;
    const stays = keptThread(thread, input.readKnown());
    if (stays !== null) {
      kept.push(stays);
      continue;
    }
    let didArchive = false;
    const result = await input.archive(thread, () => {
      didArchive = true;
    });
    // A failure after the archive is only a failed change of view.
    if (result._tag === "Success" || didArchive) {
      archived += 1;
      continue;
    }
    failed.push(thread);
    if (firstError === null && !isAtomCommandInterrupted(result)) {
      firstError = squashAtomCommandFailure(result);
    }
  }
  return { archived, kept, failed, firstError };
}

const MAX_NAMED_THREADS = 3;

function nameThreads(names: ReadonlyArray<string>, locale: string, m: MessageResolver): string {
  const more = names.length - MAX_NAMED_THREADS;
  return formatConjunctionList(
    more > 0 ? [...names.slice(0, MAX_NAMED_THREADS), m(msg`${{ count: more }} more`)] : [...names],
    locale,
    m,
  );
}

/** Names the threads that stayed and says why, or null when all of them left the list. */
export function archiveLeftoverMessage(
  result: ArchiveBatchResult,
  locale: string,
  m: MessageResolver,
): { readonly title: string; readonly description: string } | null {
  const { archived, kept, failed } = result;
  const left = kept.length + failed.length;
  if (left === 0) return null;
  const keptNames = (reason: KeptReason) => {
    const names = kept.flatMap((thread) =>
      thread.reason !== reason
        ? []
        : [
            thread.heldBy === null
              ? m(msg`“${{ title: thread.title }}”`)
              : m(msg`“${{ child: thread.heldBy }}” in “${{ title: thread.title }}”`),
          ],
    );
    return names.length === 0 ? null : nameThreads(names, locale, m);
  };
  const working = keptNames("working");
  const approval = keptNames("approval");
  const answer = keptNames("answer");
  const failedNames =
    failed.length === 0
      ? null
      : nameThreads(
          failed.map(({ title }) => m(msg`“${{ title }}”`)),
          locale,
          m,
        );
  return {
    title:
      archived === 0
        ? m(
            msg`${plural(
              { count: left },
              {
                one: part`${{ count: left }} thread was not archived`,
                other: part`${{ count: left }} threads were not archived`,
              },
            )}`,
          )
        : m(
            msg`${plural(
              { count: archived + left },
              {
                one: part`Archived ${{ archived }} of ${{ count: archived + left }} thread`,
                other: part`Archived ${{ archived }} of ${{ count: archived + left }} threads`,
              },
            )}`,
          ),
    description: [
      working === null ? null : m(msg`Still working: ${{ threads: working }}.`),
      approval === null ? null : m(msg`Waiting for your approval: ${{ threads: approval }}.`),
      answer === null ? null : m(msg`Waiting for your answer: ${{ threads: answer }}.`),
      failedNames === null
        ? null
        : m(
            msg`Not archived: ${{ threads: failedNames }}. ${{
              reason: thrownErrorMessage(result.firstError, m) ?? m(msg("An error occurred.")),
            }}`,
          ),
    ]
      .filter((line) => line !== null)
      .join("\n"),
  };
}
