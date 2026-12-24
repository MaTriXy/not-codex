import { ProjectId } from "@notcodex/contracts";
import { describe, it, expect } from "vite-plus/test";
import {
  resolveThreadPullRequestChains,
  type ThreadPullRequestStatus,
} from "./threadPullRequests.ts";

const link = (number: number, repo = "acme/app", host = "github.com") => ({
  projectId: ProjectId.make("p"),
  repository: repo,
  number,
  url: `https://${host}/${repo}/pull/${number}`,
  linkedAt: "2026-03-04T00:00:00Z",
});
const status = (
  number: number,
  headRef: string,
  baseRef: string,
  fields: Partial<ThreadPullRequestStatus> = {},
): ThreadPullRequestStatus => ({
  number,
  url: link(number).url,
  headRef,
  baseRef,
  state: "open",
  ...fields,
});
const base = status(1, "base", "main"),
  middle = status(2, "child", "base"),
  top = status(3, "top", "child");
const order = (list: ThreadPullRequestStatus[]) =>
  resolveThreadPullRequestChains(
    list.map((x) => link(x.number)),
    list,
  ).map((chain) => chain.layers.map((layer) => layer.link.number));
describe("PR stack order", () => {
  it("walks branches from the bottom and keeps sibling depths", () => {
    const chains = resolveThreadPullRequestChains(
      [link(2), link(3), link(1), link(4), link(2)],
      [base, top, status(4, "sibling", "base"), middle],
    );
    expect(chains.map((c) => c.layers.map((l) => [l.link.number, l.depth]))).toEqual([
      [
        [1, 0],
        [2, 1],
        [3, 2],
        [4, 1],
      ],
    ]);
  });
  it("uses the only open parent after a branch reopens", () => {
    const other = status(4, "base", "main");
    expect(order([{ ...base, state: "closed" }, middle, other])).toEqual([[1], [4, 2]]);
    expect(order([base, middle, other])).toEqual([[1], [2], [4]]);
    expect(order([{ ...base, state: "closed" }, middle, { ...other, state: "merged" }])).toEqual([
      [1],
      [2],
      [4],
    ]);
  });
  it("separates earlier merges, forks, partial results and cycles", () => {
    expect(
      order([base, { ...middle, state: "merged", terminalAt: "2026-02-28T12:00:00Z" }]),
    ).toEqual([[1], [2]]);
    expect(order([{ ...base, isCrossRepository: true }, middle])).toEqual([[1], [2]]);
    expect(order([base, { ...middle, baseRef: "BASE" }])).toEqual([[1], [2]]);
    expect(order([{ ...base, baseRef: "top" }, middle, top])).toEqual([[1], [2], [3]]);
    const rows = resolveThreadPullRequestChains([link(1), link(2)], [middle, null]);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.layers[0]?.status).toBeNull();
  });
  it("never joins repositories or hosts by PR number or branch alone", () => {
    for (const child of [link(2, "org/app"), link(2, "acme/app", "github.internal")]) {
      const rows = resolveThreadPullRequestChains(
        [link(1), child],
        [base, middle, { ...middle, url: child.url }],
      );
      expect(rows).toHaveLength(2);
      expect(rows[1]?.layers[0]?.status?.url).toBe(child.url);
    }
  });
  it("does not trust a generic pull URL from an unrecognized host", () => {
    const other = link(2, "acme/app", "git.internal");
    const chains = resolveThreadPullRequestChains(
      [link(1), other],
      [base, { ...middle, url: other.url }],
    );
    expect(chains).toHaveLength(2);
    expect(chains[1]?.layers[0]?.status).toBeNull();
  });
  it("uses native order before branch names and separates conflicting positions", () => {
    const stack = { number: 7, position: 1, size: 2, base: "main" };
    const first = { ...top, stack },
      second = { ...base, stack: { ...stack, position: 2 } };
    expect(order([second, middle, first])).toEqual([[3, 1], [2]]);
    expect(order([first, { ...second, stack }])).toEqual([[3], [1]]);
    expect(order([first, { ...second, stack: { ...stack, number: 8 } }])).toEqual([[3], [1]]);
  });
});
