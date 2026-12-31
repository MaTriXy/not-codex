import { EnvironmentId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { ScopedThreadRef } from "@notcodex/contracts/environment";
import { describe, expect, it } from "vite-plus/test";

import {
  arrangeThreadFamily,
  groupThreadChildren,
  mostUrgentStatus,
  sameThreadChildren,
  withoutRowActions,
  withSideChats,
} from "./threadChildren.logic";

type ChildThread = Parameters<typeof groupThreadChildren>[0][number];

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const key = (id: string, environmentId = local) => `${environmentId}:${id}`;

let clock = 0;
function thread(
  id: string,
  options: {
    parent?: string;
    sideChat?: boolean;
    native?: boolean;
    working?: boolean;
    asks?: boolean;
    archived?: boolean;
    settled?: boolean;
    environmentId?: EnvironmentId;
    delegatedFrom?: ScopedThreadRef;
  } = {},
): ChildThread {
  clock += 1;
  const lineage = {
    parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
    relationshipToParent:
      options.parent === undefined ? null : options.sideChat ? "fork" : "subagent",
    ...(options.sideChat ? { sideChat: true } : {}),
  };
  return {
    environmentId: options.environmentId ?? local,
    id: ThreadId.make(id),
    createdAt: `2026-01-01T00:00:${String(clock % 60).padStart(2, "0")}.000Z`,
    archivedAt: options.archived ? "2026-01-02T00:00:00.000Z" : null,
    lineage,
    delegatedFrom: options.delegatedFrom,
    settledOverride: options.settled ? "settled" : null,
    hasPendingApprovals: options.asks ?? false,
    hasPendingUserInput: false,
    runtime: options.working ? { status: "running" } : null,
    source: { lineage, creationSource: options.native ? "provider" : "mcp" },
  } as unknown as ChildThread;
}

const family = (threads: ChildThread[], openKey: string | null = null, delegated: string[] = []) =>
  arrangeThreadFamily(
    key("root"),
    groupThreadChildren(threads, (ref) => delegated.includes(key(ref.threadId, ref.environmentId))),
    openKey,
  ).map((row) => [row.key, row.depth, row.parentKey]);

describe("thread families", () => {
  it("puts side chats and working tasks under their parent, children after their own parent", () => {
    clock = 0;
    expect(
      family([
        thread("root"),
        thread("side", { parent: "root", sideChat: true }),
        thread("task", { parent: "root", working: true }),
        thread("task-side", { parent: "side", sideChat: true }),
        thread("other"),
      ]),
    ).toEqual([
      [key("side"), 1, key("root")],
      [key("task-side"), 2, key("side")],
      [key("task"), 1, key("root")],
    ]);
  });

  it("leaves out finished, settled, archived and provider-native tasks", () => {
    expect(
      family([
        thread("done", { parent: "root" }),
        thread("asks", { parent: "root", asks: true }),
        thread("native", { parent: "root", native: true, working: true }),
        thread("archived", { parent: "root", sideChat: true, archived: true }),
        thread("settled", { parent: "root", sideChat: true, settled: true }),
      ]).map(([child]) => child),
    ).toEqual([key("asks")]);
  });

  it("keeps the open thread after it finished", () => {
    expect(family([thread("done", { parent: "root" })], key("done"))).toHaveLength(1);
  });

  it("gives a child of a finished task the place of that task", () => {
    expect(
      family([
        thread("done", { parent: "root" }),
        thread("nested", { parent: "done", working: true }),
      ]),
    ).toEqual([[key("nested"), 1, key("root")]]);
  });

  it("stops indenting at the third level and survives a loop of parents", () => {
    expect(
      family([
        thread("root", { parent: "d", working: true }),
        thread("a", { parent: "root", working: true }),
        thread("b", { parent: "a", working: true }),
        thread("c", { parent: "b", working: true }),
        thread("d", { parent: "c", working: true }),
      ]).map(([, depth]) => depth),
    ).toEqual([1, 2, 3, 3]);
  });

  it("lists a task on a linked machine only while its parent lists it", () => {
    const task = thread("far", {
      environmentId: remote,
      working: true,
      delegatedFrom: { environmentId: local, threadId: ThreadId.make("root") },
    });
    expect(family([task])).toEqual([]);
    expect(family([task], null, [key("far", remote)])).toEqual([
      [key("far", remote), 1, key("root")],
    ]);
  });
});

describe("sameThreadChildren", () => {
  it("ignores new times but sees a task that finished", () => {
    const group = (working: boolean) =>
      groupThreadChildren([thread("task", { parent: "root", working })], () => false);
    expect(sameThreadChildren(group(true), group(true))).toBe(true);
    expect(sameThreadChildren(group(true), group(false))).toBe(false);
  });
});

describe("mostUrgentStatus", () => {
  it("prefers what needs the user over finished and working threads", () => {
    expect(
      mostUrgentStatus([{ icon: "working" }, null, { icon: "done" }, { icon: "approval" }]),
    ).toEqual({ icon: "approval" });
    expect(mostUrgentStatus([null])).toBeNull();
  });
});

it("searches the side chats of the listed threads, and no others", () => {
  const root = thread("root");
  const chat = thread("chat", { parent: "root", sideChat: true });
  const nested = thread("nested", { parent: "chat", sideChat: true });
  const task = thread("task", { parent: "root", working: true });
  const settled = thread("settled", { parent: "root", sideChat: true, settled: true });
  const hidden = thread("hidden");
  const hiddenChat = thread("hidden-chat", { parent: "hidden", sideChat: true });
  const all = [root, chat, nested, task, settled, hidden, hiddenChat];
  expect(withSideChats([root], all).map(({ id }) => id)).toEqual(["root", "chat", "nested"]);
});

it("leaves out menu entries that only change a list row, and keeps the separators", () => {
  const items = [
    { id: "pin", label: "Pin" },
    { id: "settle", label: "Settle" },
    { id: "snooze", label: "Snooze" },
    { id: "rename", label: "Rename", separatorBefore: true },
    { id: "regenerate-title", label: "Regenerate title" },
    { id: "archive", label: "Archive" },
  ];
  expect(withoutRowActions(items)).toEqual([
    { id: "settle", label: "Settle" },
    { id: "regenerate-title", label: "Regenerate title", separatorBefore: true },
    { id: "archive", label: "Archive" },
  ]);
});
