import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import {
  resolveSideThreadOpenTarget,
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@notcodex/client-runtime/side-thread";
import { threadKey as atomThreadKey } from "@notcodex/client-runtime/state/entities";
import { shouldRecedeThreadListRow } from "@notcodex/client-runtime/state/thread-status";
import { resolveThreadActivityTimestamp } from "@notcodex/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@notcodex/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { part, plural, useGT } from "gt-react";
import { BotIcon, ChevronRightIcon, MessagesSquareIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent, SyntheticEvent } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { getClientSettings } from "~/hooks/useSettings";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { cn, isMacPlatform } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { isThreadPoppedOut } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { SidebarThreadSummary } from "~/types";
import { useUiStateStore } from "~/uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import {
  RelativeTimeLabel,
  resolveSidebarThreadStatus,
  ThreadTopStatusLabel,
  TopStatusIcon,
} from "./SidebarThreadRow";
import {
  arrangeThreadFamily,
  groupThreadChildren,
  mostUrgentStatus,
  sameThreadChildren,
  type ThreadFamilyRow,
  withoutRowActions,
} from "./threadChildren.logic";

const childrenByParentAtom = Atom.make((get) => {
  const delegated = get(environmentThreadShells.delegatedUnderParentAtom);
  return groupThreadChildren(get(environmentThreadShells.quietThreadShellsAtom), (ref) =>
    delegated.has(atomThreadKey(ref)),
  );
}).pipe(Atom.withEquality(sameThreadChildren), Atom.withLabel("sidebar-thread-children"));

const FOLDED_FAMILIES_KEY = "notcodex:sidebar:folded-thread-families";
const FoldedFamilies = Schema.Array(Schema.String);
const NO_FOLDED_FAMILIES: ReadonlyArray<string> = [];
const MAX_FOLDED_FAMILIES = 200;

// The family sits inside its parent's sortable item. A press or key here must not drag the parent.
const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();

/**
 * The side chats and tasks a thread started, as a tree under its row. It renders inside the
 * parent's list item, so a dragged parent takes its children along.
 */
export function SidebarThreadChildren(props: {
  readonly thread: Pick<SidebarThreadSummary, "environmentId" | "id">;
}) {
  const rootRef = scopeThreadRef(props.thread.environmentId, props.thread.id);
  const rootKey = scopedThreadKey(rootRef);
  const byParent = useAtomValue(childrenByParentAtom);
  return byParent.has(rootKey) ? <ThreadFamily rootRef={rootRef} rootKey={rootKey} /> : null;
}

function ThreadFamily({
  rootRef,
  rootKey,
}: {
  readonly rootRef: ScopedThreadRef;
  readonly rootKey: string;
}) {
  const gt = useGT();
  const byParent = useAtomValue(childrenByParentAtom);
  const routeRef = useThreadRouteRef();
  const openKey = routeRef === null ? null : scopedThreadKey(routeRef);
  const [foldedFamilies, setFoldedFamilies] = useLocalStorage(
    FOLDED_FAMILIES_KEY,
    NO_FOLDED_FAMILIES,
    FoldedFamilies,
  );
  const rows = arrangeThreadFamily(rootKey, byParent, openKey);
  if (rows.length === 0) return null;
  const folded = foldedFamilies.includes(rootKey);
  // The open thread stays visible inside a folded family, as it does in a folded section.
  const shownRows = folded ? rows.filter((row) => row.key === openKey) : rows;
  const count = rows.length;
  const label = rows.every((row) => row.kind === "side-chat")
    ? gt`${plural(
        { count },
        { one: part`${{ count }} side chat`, other: part`${{ count }} side chats` },
      )}`
    : gt`${plural(
        { count },
        { one: part`${{ count }} child thread`, other: part`${{ count }} child threads` },
      )}`;
  const familyKey = `family:${rootKey}`;
  return (
    <div
      data-thread-children=""
      role="group"
      aria-label={label}
      // The row lies over others while its parent is dragged.
      className="rounded-b-md pb-1 ps-3 [.z-20>&]:bg-sidebar"
      onPointerDown={stopPropagation}
      onKeyDown={stopPropagation}
    >
      <button
        type="button"
        data-sidebar-row={familyKey}
        data-sidebar-parent={rootKey}
        aria-expanded={!folded}
        className="flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-start text-xs text-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() =>
          setFoldedFamilies((keys) =>
            keys.includes(rootKey)
              ? keys.filter((key) => key !== rootKey)
              : [...keys, rootKey].slice(-MAX_FOLDED_FAMILIES),
          )
        }
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 transition-transform motion-reduce:transition-none rtl:-scale-x-100",
            !folded && "rotate-90 rtl:rotate-90",
          )}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {folded ? <FoldedFamilyStatus rows={rows} openKey={openKey} /> : null}
      </button>
      {shownRows.map((row) => (
        <ThreadChildRow
          key={row.key}
          row={folded ? { ...row, parentKey: rootKey, depth: 1 } : row}
          navigationParent={row.parentKey === rootKey || folded ? familyKey : row.parentKey}
          rootRef={rootRef}
          active={row.key === openKey}
        />
      ))}
    </div>
  );
}

function useThreadChildStatus(thread: SidebarThreadSummary, threadKey: string) {
  const gt = useGT();
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  return resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    null,
    gt,
  );
}

/** The most urgent status of the hidden rows, so a fold never hides an agent that waits. */
function FoldedFamilyStatus(props: {
  readonly rows: ReadonlyArray<ThreadFamilyRow>;
  readonly openKey: string | null;
}) {
  const gt = useGT();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const visitedAtByKey = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hiddenKeys = new Set(
    props.rows.filter((row) => row.key !== props.openKey).map((row) => row.key),
  );
  const status = mostUrgentStatus(
    threads.map((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      return hiddenKeys.has(key)
        ? resolveSidebarThreadStatus(
            thread,
            resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedAtByKey[key]),
            null,
            gt,
          ).topStatus
        : null;
    }),
  );
  return status === null ? null : (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 font-medium", status.className)}
      data-testid="folded-family-status"
    >
      <TopStatusIcon icon={status.icon} />
      {status.label}
    </span>
  );
}

function ThreadChildRow(props: {
  readonly row: ThreadFamilyRow;
  readonly navigationParent: string;
  readonly rootRef: ScopedThreadRef;
  readonly active: boolean;
}) {
  const thread = useQuietThreadShell(props.row.ref);
  return thread === null ? null : <LoadedThreadChildRow {...props} thread={thread} />;
}

const INDENT_CLASS_NAMES = ["ps-1.5", "ps-5", "ps-8.5"] as const;

function LoadedThreadChildRow({
  row,
  navigationParent,
  rootRef,
  active,
  thread,
}: {
  readonly row: ThreadFamilyRow;
  readonly navigationParent: string;
  readonly rootRef: ScopedThreadRef;
  readonly active: boolean;
  readonly thread: SidebarThreadSummary;
}) {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { status, topStatus, isUnread, isWoke } = useThreadChildStatus(thread, row.key);
  const recedes = shouldRecedeThreadListRow({
    status,
    isUnread,
    isWoke,
    isActive: active,
    isSelected: false,
  });
  const { openMenu } = useThreadActionMenu({
    threadRef: row.ref,
    projectCwd: null,
    canShareWithGuest: false,
    filterItems: withoutRowActions,
  });
  const Icon = row.kind === "side-chat" ? MessagesSquareIcon : BotIcon;
  const kind =
    row.kind === "side-chat"
      ? gt({ context: "kind of child thread" })`Side chat`
      : gt({ context: "kind of child thread" })`Task`;

  // Where the setting says, or the other place for a modifier or middle click.
  const open = (intent: SideThreadOpenIntent) => {
    if (isMobile) setOpenMobile(false);
    const target = resolveSideThreadOpenTarget({
      preference: getClientSettings().sideThreadOpenTarget,
      intent,
      panelAvailable:
        row.ref.environmentId === rootRef.environmentId && !isThreadPoppedOut(rootRef),
    });
    if (target === "panel") {
      useRightPanelStore.getState().openThread(rootRef, row.ref.threadId);
    }
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(target === "panel" ? rootRef : row.ref),
    });
  };
  const intentOf = (event: MouseEvent | KeyboardEvent) =>
    sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform));

  return (
    <SharedTooltipTrigger
      side="right"
      label={thread.title}
      render={
        <button
          type="button"
          data-sidebar-row={row.key}
          data-sidebar-parent={navigationParent}
          aria-current={active ? "page" : undefined}
          aria-label={[thread.title, kind, topStatus?.label].filter(Boolean).join(", ")}
          className={cn(
            "group/child-row relative flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pe-2 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            INDENT_CLASS_NAMES[row.depth - 1],
            active
              ? "bg-sidebar-row-active text-sidebar-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
              : "text-sidebar-foreground hover:bg-sidebar-row-hover",
          )}
          onClick={(event) => open(intentOf(event))}
          onMouseDown={(event) => {
            // Keeps the browser's autoscroll from starting under a middle click.
            if (event.button === 1) event.preventDefault();
          }}
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            open("alternate");
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
          }}
        />
      }
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          recedes &&
            "text-sidebar-foreground/75 group-hover/child-row:text-sidebar-foreground group-focus-visible/child-row:text-sidebar-foreground",
        )}
        dir={textDirection(thread.title)}
      >
        {thread.title}
      </span>
      <span className="inline-flex shrink-0 items-center text-xs text-muted-foreground tabular-nums">
        {topStatus ? (
          <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
        ) : (
          <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
        )}
      </span>
    </SharedTooltipTrigger>
  );
}
