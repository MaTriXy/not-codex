import { threadPullRequestStatus } from "@notcodex/shared/threadPullRequests";
import { visibleThreadPullRequest, visibleBranchStatus } from "@notcodex/shared/sourceControl";
import type { EnvironmentThreadShell } from "@notcodex/client-runtime/state/shell";
import { createLinkedPullRequestDetailAtomFamily } from "@notcodex/client-runtime/state/pull-requests";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { presentThreadPr, type ThreadPrPresentation } from "./thread-pr-presentation";
import { vcsEnvironment } from "./vcs";

const linkedPullRequestDetailAtom = createLinkedPullRequestDetailAtomFamily(connectionAtomRuntime);

export {
  presentThreadPr,
  type ThreadPr,
  type ThreadPrPresentation,
} from "./thread-pr-presentation";

/**
 * Live PR status for a thread's branch. Subscriptions are deduplicated per
 * (environmentId, cwd) by the atom family, so many rows on the same worktree
 * or project root share one stream — and virtualization means only visible
 * rows subscribe at all.
 */
export function useThreadPr(
  thread: EnvironmentThreadShell,
  projectCwd: string | null,
): ThreadPrPresentation | null {
  const prTarget = visibleThreadPullRequest(thread);
  const cwd = thread.worktreePath ?? projectCwd;
  const gitStatus = useEnvironmentQuery(
    prTarget == null && thread.branch !== null && cwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd },
        })
      : null,
  );
  const linkedPullRequest = useEnvironmentQuery(
    prTarget == null
      ? null
      : linkedPullRequestDetailAtom({
          environmentId: thread.environmentId,
          input: {
            projectId: prTarget.projectId,
            repository: prTarget.repository,
            number: prTarget.number,
          },
        }),
  );

  if (prTarget != null) {
    const detail = threadPullRequestStatus(prTarget, linkedPullRequest.data);
    return detail === null
      ? null
      : presentThreadPr(detail, {
          kind: detail.provider,
          name: detail.provider,
          baseUrl: "",
        });
  }

  const status = gitStatus.data;
  if (status === null || thread.branch === null || status.refName !== thread.branch) {
    return null;
  }
  const branchPr = visibleBranchStatus(thread, status.pr);
  if (!branchPr) {
    return null;
  }
  return presentThreadPr(branchPr, status.sourceControlProvider);
}
