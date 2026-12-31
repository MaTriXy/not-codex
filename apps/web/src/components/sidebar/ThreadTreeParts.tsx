import { ChevronRightIcon, CornerDownRightIcon } from "lucide-react";
import type { CSSProperties, MouseEvent } from "react";
import { cn } from "~/lib/utils";
import { isBlockedOnUser, type ThreadTreeStatus } from "./threadTree.logic";

const INDENT_PX = 14;

/** One label and hue per status, shared by a thread's own row and a folded parent. */
export const THREAD_STATUS_DISPLAY: Record<
  ThreadTreeStatus,
  { readonly label: string; readonly className: string }
> = {
  approval: { label: "Approval", className: "text-amber-700 dark:text-amber-300" },
  input: { label: "Input", className: "text-indigo-600 dark:text-indigo-300" },
  failed: { label: "Failed", className: "text-red-700 dark:text-red-300" },
  woke: { label: "Woke", className: "text-amber-700 dark:text-amber-300" },
  done: { label: "Done", className: "text-emerald-700 dark:text-emerald-300" },
  working: { label: "Working", className: "text-sky-600 dark:text-sky-400" },
  monitoring: { label: "Monitoring", className: "text-sky-600 dark:text-sky-400" },
};

export function threadTreeIndentStyle(depth: number): CSSProperties | undefined {
  return depth === 0 ? undefined : { paddingLeft: depth * INDENT_PX };
}

/** The light lines in the indent that join a child to its parent. */
export function ThreadTreeLines(props: { depth: number; rails: number }) {
  if (props.depth === 0) return null;
  const left = (level: number) => (level - 0.5) * INDENT_PX;
  return (
    <span
      aria-hidden
      data-testid="thread-tree-lines"
      className="pointer-events-none absolute inset-y-0 left-0 opacity-15"
    >
      {Array.from({ length: props.depth }, (_, index) => index + 1).map((level) =>
        props.rails & (1 << level) ? (
          <span
            key={level}
            className="absolute inset-y-0 w-px bg-sidebar-foreground"
            style={{ left: left(level) }}
          />
        ) : level === props.depth ? (
          <span
            key={level}
            className="absolute top-0 bottom-1/2 w-px bg-sidebar-foreground"
            style={{ left: left(level) }}
          />
        ) : null,
      )}
      <span
        className="absolute top-1/2 h-px bg-sidebar-foreground"
        style={{ left: left(props.depth) + 1, width: INDENT_PX / 2 - 1 }}
      />
    </span>
  );
}

/** Marks a child whose parent is not above it in the same section. */
export function ThreadChildMark(props: { parentTitle: string }) {
  const label = `Child of ${props.parentTitle}`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex shrink-0 items-center text-muted-foreground/60"
    >
      <CornerDownRightIcon aria-hidden className="size-3" />
    </span>
  );
}

export function ThreadTreeToggle(props: {
  childCount: number;
  collapsed: boolean;
  hiddenStatus: ThreadTreeStatus | null;
  onToggle: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const status = props.hiddenStatus ? THREAD_STATUS_DISPLAY[props.hiddenStatus] : null;
  const label = `${props.collapsed ? "Show" : "Hide"} ${props.childCount} child ${
    props.childCount === 1 ? "thread" : "threads"
  }${status ? ` (${status.label})` : ""}`;
  return (
    <button
      type="button"
      aria-expanded={!props.collapsed}
      aria-label={label}
      title={label}
      data-testid="thread-tree-toggle"
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        props.onToggle();
      }}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      className="relative inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-0.5 text-xs text-muted-foreground/65 tabular-nums outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          !props.collapsed && "rotate-90",
        )}
      />
      {props.childCount}
      {status ? (
        <span className={cn("ml-0.5 inline-flex items-center gap-1 font-medium", status.className)}>
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {isBlockedOnUser(props.hiddenStatus) ? status.label : null}
        </span>
      ) : null}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 size-[max(100%,2rem)] -translate-1/2 pointer-fine:hidden"
      />
    </button>
  );
}
