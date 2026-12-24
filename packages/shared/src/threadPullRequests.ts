import type {
  PullRequestDetail,
  ThreadLinkedPullRequest,
  VcsStatusResult,
} from "@notcodex/contracts";
import { matchesLinkedPullRequestUrl, parseChangeRequestUrl } from "./sourceControl.ts";

export type PullRequestStatusDetail = Pick<
  PullRequestDetail,
  | "number"
  | "title"
  | "url"
  | "baseBranch"
  | "headBranch"
  | "state"
  | "mergedAt"
  | "closedAt"
  | "stack"
  | "isCrossRepository"
>;

export function pullRequestDetailToVcsStatus(
  detail: PullRequestStatusDetail,
): NonNullable<VcsStatusResult["pr"]> {
  const terminalAt =
    detail.state === "merged"
      ? detail.mergedAt
      : detail.state === "closed"
        ? detail.closedAt
        : null;
  return {
    number: detail.number,
    title: detail.title,
    url: detail.url,
    baseRef: detail.baseBranch,
    headRef: detail.headBranch,
    ...(detail.stack ? { stack: detail.stack } : {}),
    ...(detail.isCrossRepository !== undefined
      ? { isCrossRepository: detail.isCrossRepository }
      : {}),
    ...(terminalAt ? { terminalAt } : {}),
    state: detail.state,
  };
}

type PullRequest = NonNullable<VcsStatusResult["pr"]>;
export type ThreadPullRequestStatus = Pick<
  PullRequest,
  "number" | "url" | "state" | "terminalAt" | "explicitlyLinked" | "isCrossRepository" | "stack"
> &
  Partial<Pick<PullRequest, "baseRef" | "headRef" | "title">>;

export interface ThreadPullRequestRow {
  readonly link: ThreadLinkedPullRequest;
  readonly status: ThreadPullRequestStatus | null;
}

export interface ThreadPullRequestChain {
  readonly kind: "native" | "derived";
  readonly layers: readonly (ThreadPullRequestRow & { readonly depth: number })[];
}

export function matchesThreadPullRequest(
  link: Pick<ThreadLinkedPullRequest, "number" | "url">,
  status: ThreadPullRequestStatus,
) {
  return link.number === status.number && matchesLinkedPullRequestUrl(link, status.url);
}

/** During reconnects the live query can be missing or older than the saved result. */
export function threadPullRequestStatus(
  link: ThreadLinkedPullRequest,
  detail: PullRequestDetail | null,
) {
  const saved =
    link.snapshot && matchesThreadPullRequest(link, link.snapshot) ? link.snapshot : null;
  if (!detail || detail.projectId !== link.projectId || !matchesThreadPullRequest(link, detail))
    return saved;
  if (
    saved &&
    (Date.parse(saved.updatedAt) > Date.parse(detail.updatedAt) ||
      (saved.state === "merged" && detail.state !== "merged"))
  )
    return saved;
  return { ...pullRequestDetailToVcsStatus(detail), provider: detail.provider };
}

// Always pair by identity. A slow or failed query can leave a hole in the answers.
export function resolveThreadPullRequestChains(
  links: readonly ThreadLinkedPullRequest[],
  statuses: readonly (ThreadPullRequestStatus | null)[],
): readonly ThreadPullRequestChain[] {
  const groups = new Map<string, ThreadPullRequestRow[]>();
  const seen = new Set<string>();
  for (const link of links) {
    const ref = parseChangeRequestUrl(link.url);
    const repo = ref && ref.number === link.number ? ref.host + "/" + ref.repository : null;
    const id = repo ? repo + "#" + link.number : link.url;
    if (seen.has(id)) continue;
    seen.add(id);
    const status = repo
      ? (statuses.find((item) => item && matchesThreadPullRequest(link, item)) ?? null)
      : null;
    const key = repo ?? id;
    const rows = groups.get(key) ?? [];
    rows.push({ link, status });
    groups.set(key, rows);
  }
  const result: ThreadPullRequestChain[] = [];
  for (const rows of groups.values()) {
    const native = new Map<number, ThreadPullRequestRow[]>();
    const remaining: ThreadPullRequestRow[] = [];
    const heads = new Map<string, ThreadPullRequestRow[]>();
    for (const row of rows) {
      const stack = row.status?.stack;
      if (stack) {
        const layers = native.get(stack.number) ?? [];
        layers.push(row);
        native.set(stack.number, layers);
        continue;
      }
      remaining.push(row);
      if (row.status?.headRef && !row.status.isCrossRepository) {
        const candidates = heads.get(row.status.headRef) ?? [];
        candidates.push(row);
        heads.set(row.status.headRef, candidates);
      }
    }
    for (const members of native.values()) {
      members.sort((a, b) => a.status!.stack!.position - b.status!.stack!.position);
      // A provider may still be refreshing a reordered stack.
      if (new Set(members.map((row) => row.status!.stack!.position)).size !== members.length) {
        for (const row of members) result.push({ kind: "native", layers: [{ ...row, depth: 0 }] });
      } else
        result.push({ kind: "native", layers: members.map((row, depth) => ({ ...row, depth })) });
    }

    const children = new Map<ThreadPullRequestRow, ThreadPullRequestRow[]>();
    const roots: ThreadPullRequestRow[] = [];
    for (const row of remaining) {
      const candidates = (row.status?.baseRef && heads.get(row.status.baseRef)) || [];
      const active =
        candidates.length > 1 ? candidates.filter((c) => c.status?.state === "open") : candidates;
      const parent = active.length === 1 ? active[0] : undefined;
      const landed = row.status?.state !== "open" ? Date.parse(row.status?.terminalAt ?? "") : NaN;
      if (!parent || parent === row || landed < Date.parse(parent.link.linkedAt ?? "")) {
        roots.push(row);
        continue;
      }
      const siblings = children.get(parent) ?? [];
      siblings.push(row);
      children.set(parent, siblings);
    }
    const placed = new Set<ThreadPullRequestRow>();
    for (const root of roots) {
      const layers: Array<ThreadPullRequestRow & { depth: number }> = [];
      const pending = [{ row: root, depth: 0 }];
      while (pending.length) {
        const { row, depth } = pending.pop()!;
        if (placed.has(row)) continue;
        placed.add(row);
        layers.push({ ...row, depth });
        const next = children.get(row) ?? [];
        for (let i = next.length - 1; i >= 0; i--)
          pending.push({ row: next[i]!, depth: depth + 1 });
      }
      result.push({ kind: "derived", layers });
    }
    // Cycles have no trustworthy bottom. Do not transfer ownership between their members.
    for (const row of remaining)
      if (!placed.has(row)) result.push({ kind: "derived", layers: [{ ...row, depth: 0 }] });
  }
  return result;
}
