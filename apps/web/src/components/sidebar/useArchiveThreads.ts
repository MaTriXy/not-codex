import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import { settlePromise } from "@notcodex/client-runtime/state/runtime";
import { isOlderSettledThreadShell } from "@notcodex/contracts/orchestrationV2";
import { useRouter } from "@tanstack/react-router";
import { getLocale, part, plural, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useClientSettings } from "~/hooks/useSettings";
import { useThreadActions } from "~/hooks/useThreadActions";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell, readThreadShells } from "~/state/entities";
import { olderSettledThreads, threadFamilies } from "~/state/threads";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { resolveThreadRouteRef } from "~/threadRoutes";
import type { SidebarThreadSummary } from "~/types";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { archiveLeftoverMessage, archiveThreadBatch, hasSideChats } from "./threadArchive.logic";

type OlderSettledScope = Parameters<typeof olderSettledThreads.pagesAtom>[0];

const LOAD_TIMEOUT_MS = 15_000;
const keyOf = (thread: SidebarThreadSummary) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * Loads every settled thread of one scope that this client does not hold yet. The rows stay in the
 * thread list until `release` runs. `threads` is null when they could not be loaded.
 */
async function loadOlderSettledThreads(scope: OlderSettledScope): Promise<{
  readonly threads: ReadonlyArray<SidebarThreadSummary> | null;
  readonly release: () => void;
}> {
  const older = appAtomRegistry.get(olderSettledThreads.olderSettledAtom(scope.environmentId));
  if (older === null) return { threads: [], release: () => {} };
  const releases: Array<() => void> = [];
  const release = () => releases.forEach((run) => run());
  for (let pages = 1; ; pages += 1) {
    releases.push(
      threadFamilies.mountRows(
        appAtomRegistry,
        scope.environmentId,
        olderSettledThreads.rowsKey(scope, pages),
        olderSettledThreads.pageRowsAtom(scope, pages),
      ),
    );
    const atom = olderSettledThreads.pagesAtom(scope, pages);
    const loaded = await waitForAtomValue({
      registry: appAtomRegistry,
      atom,
      predicate: ({ status }) => status !== "pending",
      timeoutMs: LOAD_TIMEOUT_MS,
    });
    const { status, frontier, reads } = appAtomRegistry.get(atom);
    if (!loaded || status !== "ready") return { threads: null, release };
    if (frontier !== null) continue;
    const threads = reads.flatMap((read) =>
      read.threads.flatMap(({ id }) => {
        const thread = readThreadShell(scopeThreadRef(scope.environmentId, id));
        return thread !== null && isOlderSettledThreadShell(thread.source, older.beforeMs)
          ? [thread]
          : [];
      }),
    );
    return { threads, release };
  }
}

/** Archive for several threads at once, with one message that names the threads that stayed. */
export function useArchiveThreads() {
  const router = useRouter();
  const gt = useGT();
  const m = useMessages();
  const { archiveThread } = useThreadActions();
  const confirmThreadArchive = useClientSettings((settings) => settings.confirmThreadArchive);
  const [isArchivingSettled, setIsArchivingSettled] = useState(false);

  const archiveThreads = async (
    threads: ReadonlyArray<SidebarThreadSummary>,
    belongs: (thread: SidebarThreadSummary) => boolean = () => true,
  ) => {
    const openRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    const result = await archiveThreadBatch({
      threads,
      openThreadKey: openRef === null ? null : scopedThreadKey(openRef),
      read: (thread) => {
        const current = readThreadShell(scopeThreadRef(thread.environmentId, thread.id));
        return current !== null && belongs(current) ? current : null;
      },
      readKnown: readThreadShells,
      archive: (thread, onArchived) =>
        archiveThread(scopeThreadRef(thread.environmentId, thread.id), { onArchived }),
    });
    const leftover = archiveLeftoverMessage(result, getLocale(), m);
    if (leftover !== null) {
      toastManager.add(
        stackedThreadToast({
          type: result.failed.length > 0 ? "error" : "warning",
          ...leftover,
          data: { copyText: `${leftover.title}\n${leftover.description}` },
        }),
      );
    }
  };

  /** Follows the user's setting for the question; false when the user said no. */
  const archiveSelectedThreads = async (
    threads: ReadonlyArray<SidebarThreadSummary>,
  ): Promise<boolean> => {
    const count = threads.length;
    if (
      confirmThreadArchive &&
      !(await requestConfirmDialog(
        gt`${plural(
          { count },
          {
            one: part`Archive ${{ count }} thread?`,
            other: part`Archive ${{ count }} threads?`,
          },
        )}`,
        { confirmLabel: gt({ context: "verb, archives threads" })`Archive` },
      ))
    ) {
      return false;
    }
    await archiveThreads(threads);
    return true;
  };

  const confirmAndArchiveSettled = async (
    targets: ReadonlyArray<SidebarThreadSummary>,
    projectNames: ReadonlyArray<string>,
  ) => {
    const count = targets.length;
    if (count === 0) return;
    const [project] = projectNames;
    const question =
      project !== undefined && projectNames.length === 1
        ? gt`${plural(
            { count },
            {
              one: part`Archive ${{ count }} settled thread in ${{ project }}?`,
              other: part`Archive ${{ count }} settled threads in ${{ project }}?`,
            },
          )}`
        : gt`${plural(
            { count },
            {
              one: part`Archive ${{ count }} settled thread?`,
              other: part`Archive ${{ count }} settled threads?`,
            },
          )}`;
    const note = hasSideChats(targets, readThreadShells())
      ? gt`Their side chats go with them. You can bring them back in Settings → Archive.`
      : gt`You can bring back archived threads in Settings → Archive.`;
    const confirmLabel = gt({ context: "verb, archives threads" })`Archive`;
    if (!(await requestConfirmDialog(`${question}\n${note}`, { confirmLabel }))) return;
    await archiveThreads(targets, (thread) => thread.settledOverride === "settled");
  };

  /** Asks first, with the exact number, and includes older threads the list does not show yet. */
  const archiveAllSettled = async (input: {
    readonly listed: ReadonlyArray<SidebarThreadSummary>;
    readonly olderScopes: ReadonlyArray<OlderSettledScope>;
    /** The projects the list is filtered to; empty for all of them. */
    readonly projectNames: ReadonlyArray<string>;
  }) => {
    if (isArchivingSettled) return;
    setIsArchivingSettled(true);
    const older = await Promise.all(input.olderScopes.map(loadOlderSettledThreads));
    if (older.some(({ threads }) => threads === null)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not load older threads`,
          description: gt`Nothing was archived. Try again when the connection is back.`,
        }),
      );
    } else {
      const targets = new Map(
        [...input.listed, ...older.flatMap(({ threads }) => threads ?? [])].map(
          (thread) => [keyOf(thread), thread] as const,
        ),
      );
      await settlePromise(() =>
        confirmAndArchiveSettled([...targets.values()], input.projectNames),
      );
    }
    for (const { release } of older) release();
    setIsArchivingSettled(false);
  };

  return { archiveSelectedThreads, archiveAllSettled, isArchivingSettled };
}
