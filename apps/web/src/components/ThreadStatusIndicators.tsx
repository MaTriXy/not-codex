import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@notcodex/client-runtime/environment";

import type { EnvironmentId, ThreadLinkedPullRequest, VcsStatusResult } from "@notcodex/contracts";
import { CloudIcon, FolderGit2Icon, GitPullRequestIcon, TerminalIcon } from "lucide-react";
import { useMemo } from "react";
import {
  resolveThreadPullRequestChains,
  threadPullRequestStatus,
  matchesThreadPullRequest,
} from "@notcodex/shared/threadPullRequests";
import {
  visibleThreadPullRequests,
  visibleThreadPullRequest,
  visibleBranchStatus,
} from "@notcodex/shared/sourceControl";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { useAtomCommand } from "../state/use-atom-command";
import { threadEnvironment } from "../state/threads";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { useProject } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { linkedPullRequestDetailAtom, useLinkedDetailsQuery } from "../state/pullRequests";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { vcsEnvironment } from "../state/vcs";
import { useUiStateStore } from "../uiStateStore";
import { resolveChangeRequestPresentation } from "../sourceControlPresentation";
import { resolveThreadStatusPill, type ThreadStatusPill } from "./Sidebar.logic";
import type { SidebarThreadSummary } from "../types";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

export interface PrStatusIndicator {
  label: string;
  colorClass: string;
  tooltip: string;
  url: string;
}

export interface TerminalStatusIndicator {
  label: "Terminal process running";
  colorClass: string;
  pulse: boolean;
}

export type ThreadPr = VcsStatusResult["pr"];

export interface LinkedThreadPullRequestStatus {
  readonly pr: NonNullable<ThreadPr>;
  readonly sourceControlProvider: NonNullable<VcsStatusResult["sourceControlProvider"]>;
}

export function ThreadPullRequestMenu({
  thread,
  primary,
  additional,
}: {
  thread: SidebarThreadSummary;
  primary: ThreadPr;
  additional: readonly NonNullable<ThreadPr>[];
}) {
  const links = visibleThreadPullRequests(thread);
  const openPrLink = useOpenPrLink();
  const update = useAtomCommand(threadEnvironment.updateMetadata);
  if (!links.length) return null;
  const chains = resolveThreadPullRequestChains(links, [primary, ...additional]);
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Show ${links.length} linked pull requests`}
        className="shrink-0 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
        onClick={(event) => event.stopPropagation()}
      >
        #{links[0]!.number}
        {links.length > 1 ? " +" + (links.length - 1) : null}
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="end"
        className="w-72"
        viewportClassName="max-h-72 overflow-auto p-1"
      >
        {chains.map(({ kind, layers }) => (
          <div key={layers[0]!.link.url} className="border-border/50 [&+&]:border-t">
            {layers.length > 1 && (
              <div className="px-2 pt-1 text-xs text-muted-foreground">
                {kind === "native" ? "GitHub stack" : "Branch stack"} · {layers.length} PRs
              </div>
            )}
            {layers.map(({ link, status, depth }) => {
              return (
                <div
                  key={link.url}
                  className="flex items-center"
                  style={{ paddingLeft: Math.min(depth, 5) * 10 }}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-accent"
                    onClick={(event) => openPrLink(event, link.url)}
                    title={status?.title ?? link.url}
                  >
                    <span className="truncate">
                      {depth ? "↳ " : ""}
                      {link.repository}#{link.number}
                    </span>
                    <span className="text-muted-foreground">{status?.state ?? "Unknown"}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Unlink ${link.repository}#${link.number} from thread`}
                    className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={(event) => {
                      event.stopPropagation();
                      void update({
                        environmentId: thread.environmentId,
                        input: {
                          threadId: thread.id,
                          pullRequestLinks: { action: "unlink", targets: [link] },
                        },
                      });
                    }}
                  >
                    Unlink
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </PopoverPopup>
    </Popover>
  );
}

export function useAdditionalPullRequests(
  environmentId: EnvironmentId | null,
  links: readonly ThreadLinkedPullRequest[] | null | undefined,
) {
  const { values, error } = useLinkedDetailsQuery(
    !environmentId || !links
      ? []
      : links.map(({ projectId, repository, number }) => ({
          environmentId,
          input: { projectId, repository, number },
        })),
  );
  return useMemo(
    () =>
      (links ?? []).flatMap((link) => {
        const current = error
          ? null
          : values.find(
              ([, detail]) =>
                detail.projectId === link.projectId && matchesThreadPullRequest(link, detail),
            )?.[1];
        const status = threadPullRequestStatus(link, current ?? null);
        return status ? [status] : [];
      }),
    [links, values, error],
  );
}

export function useLinkedThreadPullRequest(
  environmentId: EnvironmentId | null,
  linkedPullRequest: ThreadLinkedPullRequest | null | undefined,
): LinkedThreadPullRequestStatus | null {
  const detail = useEnvironmentQuery(
    environmentId === null || linkedPullRequest == null
      ? null
      : linkedPullRequestDetailAtom({
          environmentId,
          input: {
            projectId: linkedPullRequest.projectId,
            repository: linkedPullRequest.repository,
            number: linkedPullRequest.number,
          },
        }),
  ).data;

  return useMemo(() => {
    const pr = linkedPullRequest ? threadPullRequestStatus(linkedPullRequest, detail) : null;
    return pr
      ? { pr, sourceControlProvider: { kind: pr.provider, name: pr.provider, baseUrl: "" } }
      : null;
  }, [linkedPullRequest, detail]);
}

export function prStatusIndicator(
  pr: ThreadPr,
  provider: VcsStatusResult["sourceControlProvider"] | null | undefined,
): PrStatusIndicator | null {
  if (!pr) return null;
  const presentation = resolveChangeRequestPresentation(provider);

  if (pr.state === "open") {
    return {
      label: `${presentation.shortName} open`,
      colorClass: "text-emerald-600 dark:text-emerald-300/90",
      tooltip: `#${pr.number} ${presentation.shortName} open: ${pr.title}`,
      url: pr.url,
    };
  }
  if (pr.state === "closed") {
    return {
      label: `${presentation.shortName} closed`,
      colorClass: "text-zinc-500 dark:text-zinc-400/80",
      tooltip: `#${pr.number} ${presentation.shortName} closed: ${pr.title}`,
      url: pr.url,
    };
  }
  if (pr.state === "merged") {
    return {
      label: `${presentation.shortName} merged`,
      colorClass: "text-violet-600 dark:text-violet-300/90",
      tooltip: `#${pr.number} ${presentation.shortName} merged: ${pr.title}`,
      url: pr.url,
    };
  }
  return null;
}

export function ChangeRequestStatusIcon({ className }: { className?: string }) {
  return <GitPullRequestIcon className={className} />;
}

export function resolveThreadPr(
  threadBranch: string | null,
  gitStatus: VcsStatusResult | null,
): ThreadPr | null {
  if (threadBranch === null || gitStatus === null || gitStatus.refName !== threadBranch) {
    return null;
  }

  return gitStatus.pr ?? null;
}

export function terminalStatusFromRunningIds(
  runningTerminalIds: ReadonlyArray<string>,
): TerminalStatusIndicator | null {
  if (runningTerminalIds.length === 0) {
    return null;
  }
  return {
    label: "Terminal process running",
    colorClass: "text-teal-600 dark:text-teal-300/90",
    pulse: true,
  };
}

export function ThreadWorktreeIndicator({
  thread,
}: {
  thread: Pick<SidebarThreadSummary, "id" | "branch" | "worktreePath">;
}) {
  const worktreePath = thread.worktreePath?.trim();
  if (!worktreePath) {
    return null;
  }

  const displayPath = formatWorktreePathForDisplay(worktreePath);
  const tooltip = thread.branch
    ? `Worktree: ${displayPath} (${thread.branch})`
    : `Worktree: ${displayPath}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={tooltip}
            data-testid={`thread-worktree-${thread.id}`}
            className="inline-flex items-center justify-center"
          />
        }
      >
        <FolderGit2Icon className="size-3 text-muted-foreground/40" />
      </TooltipTrigger>
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

export function ThreadStatusLabel({
  status,
  compact = false,
}: {
  status: ThreadStatusPill;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              aria-label={status.label}
              className={`inline-flex size-3.5 shrink-0 items-center justify-center ${status.colorClass}`}
            />
          }
        >
          <span
            className={`size-[9px] rounded-full ${status.dotClass} ${
              status.pulse ? "animate-status-pulse" : ""
            }`}
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{status.label}</TooltipPopup>
      </Tooltip>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={status.label}
            className={`inline-flex items-center gap-1 text-[10px] ${status.colorClass}`}
          />
        }
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${status.dotClass} ${
            status.pulse ? "animate-status-pulse" : ""
          }`}
        />
        <span className="hidden md:inline">{status.label}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">{status.label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Non-interactive leading status icons for a thread row in compact contexts
 * like the command palette. Shows the change request state icon (if present) and the
 * thread status dot, matching the sidebar's leading indicators.
 */
export function ThreadRowLeadingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const lastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(threadRef)],
  );
  const threadProject = useProject(
    useMemo(
      () => scopeProjectRef(thread.environmentId, thread.projectId),
      [thread.environmentId, thread.projectId],
    ),
  );
  const prTarget = visibleThreadPullRequest(thread);
  const threadProjectCwd = threadProject?.workspaceRoot ?? null;
  const gitCwd = thread.worktreePath ?? threadProjectCwd;
  const linkedPullRequest = useLinkedThreadPullRequest(thread.environmentId, prTarget);
  const gitStatus = useEnvironmentQuery(
    prTarget == null && thread.branch != null && gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: gitCwd },
        })
      : null,
  );
  const pr =
    prTarget == null
      ? visibleBranchStatus(thread, resolveThreadPr(thread.branch, gitStatus.data))
      : (linkedPullRequest?.pr ?? null);
  const prStatus = prStatusIndicator(
    pr,
    linkedPullRequest?.sourceControlProvider ?? gitStatus.data?.sourceControlProvider,
  );
  const threadStatus = resolveThreadStatusPill({
    thread: {
      ...thread,
      lastVisitedAt,
    },
  });

  if (!prStatus && !threadStatus) {
    return null;
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {prStatus ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                aria-label={prStatus.tooltip}
                className={`inline-flex items-center justify-center ${prStatus.colorClass}`}
              />
            }
          >
            <ChangeRequestStatusIcon className="size-3" />
          </TooltipTrigger>
          <TooltipPopup side="top">{prStatus.tooltip}</TooltipPopup>
        </Tooltip>
      ) : null}
      {threadStatus ? <ThreadStatusLabel status={threadStatus} /> : null}
    </span>
  );
}

/**
 * Non-interactive trailing status icons for a thread row in compact contexts
 * like the command palette. Shows a terminal-running indicator and a remote
 * environment indicator, matching the sidebar's trailing indicators.
 */
export function ThreadRowTrailingStatus({ thread }: { thread: SidebarThreadSummary }) {
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const environment = useEnvironment(thread.environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isRemoteThread =
    primaryEnvironmentId !== null && thread.environmentId !== primaryEnvironmentId;
  const remoteEnvLabel = environment?.label ?? null;
  const threadEnvironmentLabel = isRemoteThread ? (remoteEnvLabel ?? "Remote") : null;
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);

  if (!terminalStatus && !isRemoteThread) {
    return null;
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {terminalStatus ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label={terminalStatus.label}
                className={`inline-flex items-center justify-center ${terminalStatus.colorClass}`}
              />
            }
          >
            <TerminalIcon
              className={`size-3 ${terminalStatus.pulse ? "animate-status-pulse" : ""}`}
            />
          </TooltipTrigger>
          <TooltipPopup side="top">{terminalStatus.label}</TooltipPopup>
        </Tooltip>
      ) : null}
      {isRemoteThread ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                aria-label={threadEnvironmentLabel ?? "Remote"}
                className="inline-flex items-center justify-center"
              />
            }
          >
            <CloudIcon className="size-3 text-muted-foreground/60" />
          </TooltipTrigger>
          <TooltipPopup side="top">{threadEnvironmentLabel}</TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );
}
