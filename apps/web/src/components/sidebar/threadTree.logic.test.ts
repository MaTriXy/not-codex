import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  arrangeThreadTree,
  familyDropKey,
  nestThreadTree,
  pageThreadTree,
  reorderTreeSiblings,
  type ThreadTreeStatus,
} from "./threadTree.logic";

const env = EnvironmentId.make("env");

function thread(id: string, parent?: string, parentEnvironment = env) {
  return {
    id: ThreadId.make(id),
    environmentId: env,
    ...(parent
      ? {
          taskParent: {
            environmentId: parentEnvironment,
            threadId: ThreadId.make(parent),
            title: parent,
          },
        }
      : {}),
  };
}

function arrange(
  threads: ReturnType<typeof thread>[],
  options: {
    collapsed?: string[];
    open?: string;
    status?: Record<string, ThreadTreeStatus>;
    maxDepth?: number;
  } = {},
) {
  return arrangeThreadTree({
    threads,
    collapsedByKey: Object.fromEntries((options.collapsed ?? []).map((id) => [`env:${id}`, true])),
    openThreadKey: options.open ? `env:${options.open}` : null,
    statusOf: (item) => options.status?.[item.id] ?? null,
    ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
  });
}

const outline = (rows: ReturnType<typeof arrange>) =>
  rows.map((row) => `${"-".repeat(row.depth)}${row.thread.id}`);

describe("arrangeThreadTree", () => {
  it("puts children under their parent and keeps the section order among siblings", () => {
    const rows = arrange([
      thread("c1", "b"),
      thread("a"),
      thread("c2", "b"),
      thread("b"),
      thread("grandchild", "c1"),
    ]);
    expect(outline(rows)).toEqual(["a", "b", "-c1", "--grandchild", "-c2"]);
    expect(rows.map((row) => row.childCount)).toEqual([0, 3, 1, 0, 0]);
    expect(rows.map((row) => row.parentKey)).toEqual([null, null, "env:b", "env:c1", "env:b"]);
  });

  it("nests side chats, whose parent is always in their own environment", () => {
    const sideChat = {
      ...thread("side"),
      sideChatOf: { threadId: ThreadId.make("a"), turnId: null, title: "a" },
    };
    expect(outline(arrange([sideChat, thread("a")]))).toEqual(["a", "-side"]);
  });

  it("keeps a child at the top level when its parent is not in the section", () => {
    const rows = arrange([
      thread("orphan", "missing"),
      thread("a"),
      thread("elsewhere", "a", EnvironmentId.make("other")),
    ]);
    expect(outline(rows)).toEqual(["orphan", "a", "elsewhere"]);
  });

  it("opens parent loops without losing or repeating a thread", () => {
    const rows = arrange([
      thread("tail", "y"),
      thread("x", "z"),
      thread("y", "x"),
      thread("z", "y"),
      thread("self", "self"),
    ]);
    expect(outline(rows)).toEqual(["x", "-y", "--tail", "--z", "self"]);
  });

  it("stops indenting at the depth limit but keeps deep threads in their family", () => {
    const chain = [
      thread("n0"),
      ...Array.from({ length: 5_000 }, (_, index) => thread(`n${index + 1}`, `n${index}`)),
      thread("last"),
    ];
    const rows = arrange(chain, { maxDepth: 2 });
    expect(rows).toHaveLength(chain.length);
    expect(Math.max(...rows.map((row) => row.depth))).toBe(2);
    expect(rows.at(-1)?.thread.id).toBe("last");
    expect(rows[0]?.childCount).toBe(5_000);
  });

  it("folds a whole family and reports its most urgent hidden status", () => {
    const threads = [thread("a"), thread("b", "a"), thread("c", "b"), thread("d")];
    const status = { b: "working", c: "input", d: "failed" } as const;
    const folded = arrange(threads, { collapsed: ["a"], status });
    expect(outline(folded)).toEqual(["a", "d"]);
    expect(folded.map((row) => row.hiddenStatus)).toEqual(["input", null]);
    expect(folded[0]).toMatchObject({ collapsed: true, childCount: 2 });
    // Visible children speak for themselves.
    expect(arrange(threads, { status }).every((row) => row.hiddenStatus === null)).toBe(true);
  });

  it("keeps the open thread visible in a folded family", () => {
    const threads = [
      thread("a"),
      thread("b", "a"),
      thread("c", "b"),
      thread("other", "a"),
      thread("d", "b"),
    ];
    const rows = arrange(threads, {
      collapsed: ["a", "b"],
      open: "c",
      status: { other: "working", c: "input", d: "done" },
    });
    expect(outline(rows)).toEqual(["a", "-b", "--c"]);
    expect(rows.map((row) => row.hiddenStatus)).toEqual(["working", "done", null]);
  });

  it("ignores fold state for a thread without children and asks no status for visible rows", () => {
    const statusOf = vi.fn(() => null);
    const [row] = arrangeThreadTree({
      threads: [thread("a")],
      collapsedByKey: { "env:a": true },
      openThreadKey: null,
      statusOf,
    });
    expect(row?.collapsed).toBe(false);
    expect(statusOf).not.toHaveBeenCalled();
  });

  it("carries a line on only while a later sibling follows", () => {
    const rows = arrange([
      thread("a"),
      thread("b", "a"),
      thread("c", "b"),
      thread("d", "a"),
      thread("e", "d"),
      thread("f"),
      thread("g", "f"),
    ]);
    expect(rows.map((row) => [row.thread.id, row.rails])).toEqual([
      ["a", 0],
      ["b", 0b10],
      ["c", 0b10],
      ["d", 0],
      ["e", 0],
      ["f", 0],
      ["g", 0],
    ]);
  });
});

describe("pageThreadTree", () => {
  const rows = arrange([thread("a"), thread("b", "a"), thread("c"), thread("d", "c")]);

  it("pages visible rows and never separates a child from the parent above it", () => {
    expect(pageThreadTree(rows, 10, null)).toBe(rows);
    expect(outline([...pageThreadTree(rows, 2, null)])).toEqual(["a", "-b"]);
  });

  it("adds the open thread by itself when it lies beyond the page", () => {
    const page = pageThreadTree(rows, 0, "env:d");
    expect(page).toHaveLength(1);
    expect(page[0]).toMatchObject({ key: "env:d", depth: 0, rails: 0, parentKey: null });
    expect(pageThreadTree(rows, 3, "env:a")).toHaveLength(3);
  });
});

describe("reorderTreeSiblings", () => {
  const rows = arrange([
    thread("a"),
    thread("a1", "a"),
    thread("a2", "a"),
    thread("b"),
    thread("b1", "b"),
    thread("c"),
  ]);
  const drop = (active: string, over: string, fixed: string[] = []) =>
    reorderTreeSiblings({
      rows,
      reorderableKeys: new Set(
        rows.map((row) => row.key).filter((key) => !fixed.includes(key.slice(4))),
      ),
      activeKey: `env:${active}`,
      overKey: `env:${over}`,
    })?.map((key) => key.slice(4)) ?? null;

  it("moves a parent past whole families", () => {
    expect(drop("a", "b")).toEqual(["b", "a", "c"]);
    expect(drop("a", "b1")).toEqual(["b", "a", "c"]);
    expect(drop("c", "a2")).toEqual(["c", "a", "b"]);
  });

  it("moves a child only among its siblings", () => {
    expect(drop("a2", "a1")).toEqual(["a2", "a1"]);
    expect(drop("a1", "c")).toBeNull();
    expect(drop("a1", "b1")).toBeNull();
  });

  it("does nothing on its own family or on a thread that cannot be reordered", () => {
    expect(drop("a", "a2")).toBeNull();
    expect(drop("a", "b", ["b"])).toBeNull();
  });
});

it("nests rows into families, also below the deepest indent", () => {
  const rows = [
    { key: "a", parentKey: null },
    { key: "b", parentKey: "a" },
    { key: "c", parentKey: "b" },
    { key: "d", parentKey: "a" },
    { key: "e", parentKey: null },
  ];
  const [a, b, c, d, e] = rows;
  expect(nestThreadTree(rows)).toEqual([
    {
      row: a,
      children: [
        { row: b, children: [{ row: c, children: [] }] },
        { row: d, children: [] },
      ],
    },
    { row: e, children: [] },
  ]);
});

describe("familyDropKey", () => {
  // A family of 300 between two rows of 80.
  const siblings = [
    { key: "above", top: 0, height: 80 },
    { key: "family", top: 80, height: 300 },
    { key: "below", top: 380, height: 80 },
  ];
  const drop = (activeKey: string, dragTop: number) =>
    familyDropKey({ activeKey, siblings, dragTop });

  it("passes a small row by half of that row, however tall the family is", () => {
    expect(drop("family", 80)).toBe("family");
    expect(drop("family", 41)).toBe("family");
    expect(drop("family", 40)).toBe("above");
    expect(drop("family", 119)).toBe("family");
    expect(drop("family", 120)).toBe("below");
  });

  it("passes a tall family, and several siblings, from either end", () => {
    expect(drop("above", 149)).toBe("above");
    expect(drop("above", 150)).toBe("family");
    expect(drop("above", 340)).toBe("below");
    expect(drop("below", 230)).toBe("family");
    expect(drop("below", 40)).toBe("above");
  });

  it("stays put when the dragged row left the list", () => {
    expect(drop("gone", 40)).toBe("gone");
  });
});
