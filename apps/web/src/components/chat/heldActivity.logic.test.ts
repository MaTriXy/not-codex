import { describe, expect, it } from "vite-plus/test";
import {
  advanceHeldActivity,
  MIN_TOOL_LABEL_MS,
  startHeldActivity,
  THINKING_DELAY_MS,
  type ActivityLabel,
  type LiveActivity,
} from "./heldActivity.logic";

const T0 = 50_000;
const label = (key: string, failed = false): ActivityLabel => ({
  key,
  label: key,
  iconName: "terminal",
  failed,
});
const tool = (key: string, failed = false): LiveActivity => ({
  kind: "tool",
  label: label(key, failed),
});
const thinking = (failedTool?: string): LiveActivity => ({
  kind: "thinking",
  label: label("thinking"),
  failedTool: failedTool ? label(failedTool, true) : null,
});
const waiting: LiveActivity = { kind: "status", label: label("waiting") };

describe("advanceHeldActivity", () => {
  it("holds a tool label for the minimum time, then shows only the newest tool", () => {
    const a = startHeldActivity(tool("a"), T0);
    const b = advanceHeldActivity(a, tool("b"), T0 + 100);
    expect(b.shown.key).toBe("a");
    expect(b.waitUntil).toBe(T0 + MIN_TOOL_LABEL_MS);
    const c = advanceHeldActivity(b, tool("c"), T0 + 200);
    expect(c).toBe(b);
    const shown = advanceHeldActivity(c, tool("c"), T0 + MIN_TOOL_LABEL_MS);
    expect(shown).toMatchObject({ shown: { key: "c" }, replaced: true, waitUntil: null });
  });

  it("replaces a tool at once after its minimum time", () => {
    const a = startHeldActivity(tool("a"), T0);
    expect(advanceHeldActivity(a, tool("b"), T0 + MIN_TOOL_LABEL_MS).shown.key).toBe("b");
  });

  it("updates the text of the same tool without a new hold", () => {
    const a = startHeldActivity(tool("a"), T0);
    const next = advanceHeldActivity(
      a,
      { kind: "tool", label: { ...label("a"), label: "Ran a" } },
      T0 + 500,
    );
    expect(next.shown.label).toBe("Ran a");
    expect(next.heldUntil).toBe(a.heldUntil);
  });

  it("stops waiting when the shown tool becomes current again", () => {
    const a = startHeldActivity(tool("a"), T0);
    const pending = advanceHeldActivity(a, tool("b"), T0 + 100);
    expect(advanceHeldActivity(pending, tool("a"), T0 + 200).waitUntil).toBeNull();
  });

  it("shows failures and waiting states at once", () => {
    const a = startHeldActivity(tool("a"), T0);
    expect(advanceHeldActivity(a, tool("b", true), T0 + 1).shown).toEqual(label("b", true));
    const wait = advanceHeldActivity(a, waiting, T0 + 1);
    expect(wait.shown.key).toBe("waiting");
    expect(advanceHeldActivity(wait, tool("b"), T0 + 2).shown.key).toBe("b");
  });

  it("shows a failed tool at once and Thinking after it", () => {
    const a = startHeldActivity(tool("a"), T0);
    const failed = advanceHeldActivity(a, thinking("b"), T0 + 10);
    expect(failed.shown).toEqual(label("b", true));
    expect(advanceHeldActivity(failed, thinking("b"), T0 + 20)).toBe(failed);
    const done = advanceHeldActivity(failed, thinking("b"), T0 + 10 + MIN_TOOL_LABEL_MS);
    expect(done.shown.key).toBe("thinking");
    expect(advanceHeldActivity(done, thinking("b"), T0 + 5_000)).toBe(done);
  });

  it("keeps the previous tool while Thinking is short", () => {
    const a = startHeldActivity(tool("a"), T0);
    const idle = advanceHeldActivity(a, thinking(), T0 + 3_000);
    expect(idle.shown.key).toBe("a");
    expect(idle.waitUntil).toBe(T0 + 3_000 + THINKING_DELAY_MS);
    // The tool already had its minimum time, so the next one does not wait.
    expect(advanceHeldActivity(idle, tool("b"), T0 + 3_100).shown.key).toBe("b");
    expect(advanceHeldActivity(idle, thinking(), T0 + 4_000).shown.key).toBe("thinking");
  });

  it("shows Thinking at once when no tool came before it", () => {
    const first = startHeldActivity(thinking(), T0);
    expect(first).toMatchObject({ shown: { key: "thinking" }, waitUntil: null, replaced: false });
    expect(advanceHeldActivity(first, tool("a"), T0 + 1).shown.key).toBe("a");
  });
});
