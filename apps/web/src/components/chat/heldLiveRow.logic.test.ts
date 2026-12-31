import { describe, expect, it } from "vite-plus/test";

import {
  advanceHeldLiveRow,
  type LiveRow,
  MIN_TOOL_LABEL_MS,
  startHeldLiveRow,
} from "./heldLiveRow.logic";

const T0 = 50_000;

function tool(id: string, options: { active?: boolean; expanded?: boolean; detail?: string } = {}) {
  const entry = {
    id,
    toolCallId: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: id,
    tone: "tool" as const,
    detail: options.detail,
  };
  return {
    kind: "work-live",
    id: "live",
    createdAt: entry.createdAt,
    entry,
    groupedEntries: [entry],
    groupId: "group",
    expanded: options.expanded ?? false,
    active: options.active ?? true,
  } as unknown as LiveRow;
}

const thinking = (label?: string): LiveRow => ({
  kind: "thinking",
  id: "live",
  createdAt: null,
  ...(label === undefined ? {} : { label }),
});

const shownId = (row: LiveRow) => (row.kind === "work-live" ? row.entry.id : "thinking");

describe("advanceHeldLiveRow", () => {
  it("holds a tool label for a second, then shows only the newest tool", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    const b = advanceHeldLiveRow(a, tool("b"), T0 + 100);
    expect(shownId(b.shown)).toBe("a");
    expect(b.waitUntil).toBe(T0 + MIN_TOOL_LABEL_MS);
    const c = advanceHeldLiveRow(b, tool("c"), T0 + 200);
    expect(shownId(c.shown)).toBe("a");
    const done = advanceHeldLiveRow(c, tool("c"), T0 + MIN_TOOL_LABEL_MS);
    expect(shownId(done.shown)).toBe("c");
    expect(done.waitUntil).toBeNull();
  });

  it("replaces a tool at once after its second", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    expect(shownId(advanceHeldLiveRow(a, tool("b"), T0 + MIN_TOOL_LABEL_MS).shown)).toBe("b");
  });

  it("updates the text of the same tool without a new hold", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    const next = advanceHeldLiveRow(a, tool("a", { detail: "more" }), T0 + 500);
    expect(next.shown).toMatchObject({ entry: { detail: "more" } });
    expect(next.heldUntil).toBe(a.heldUntil);
  });

  it("stops waiting when the shown tool becomes current again", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    const pending = advanceHeldLiveRow(a, tool("b"), T0 + 100);
    expect(advanceHeldLiveRow(pending, tool("a"), T0 + 200).waitUntil).toBeNull();
  });

  it("shows waiting states and stopped tools at once", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    expect(shownId(advanceHeldLiveRow(a, thinking("Waiting on 2 agents"), T0 + 1).shown)).toBe(
      "thinking",
    );
    expect(shownId(advanceHeldLiveRow(a, tool("b", { active: false }), T0 + 1).shown)).toBe("b");
  });

  it("keeps the tool while Thinking is short", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    const idle = advanceHeldLiveRow(a, thinking(), T0 + 300);
    expect(shownId(idle.shown)).toBe("a");
    expect(shownId(advanceHeldLiveRow(idle, thinking(), T0 + 1_000).shown)).toBe("thinking");
  });

  it("shows the first tool at once after Thinking", () => {
    const first = startHeldLiveRow(thinking(), T0);
    expect(shownId(advanceHeldLiveRow(first, tool("a"), T0 + 1).shown)).toBe("a");
  });

  it("opens the group while a label is held", () => {
    const a = startHeldLiveRow(tool("a"), T0);
    const held = advanceHeldLiveRow(a, tool("b", { expanded: true }), T0 + 100);
    expect(held.shown).toMatchObject({ expanded: true, entry: { id: "a" } });
  });
});
