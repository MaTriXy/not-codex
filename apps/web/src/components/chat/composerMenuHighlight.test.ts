import { describe, expect, it } from "vite-plus/test";

import { composerMenuNeedsChoice, resolveComposerMenuActiveItemId } from "./composerMenuHighlight";

describe("resolveComposerMenuActiveItemId", () => {
  const items = [{ id: "top" }, { id: "second" }, { id: "third" }] as const;

  it("defaults to the first item when nothing is highlighted", () => {
    expect(
      resolveComposerMenuActiveItemId({
        items,
        highlightedItemId: null,
        currentSearchKey: "skill:u",
        highlightedSearchKey: null,
      }),
    ).toBe("top");
  });

  it("leaves a bare slash menu without an active item until the user picks one", () => {
    const needsChoice = composerMenuNeedsChoice({ kind: "slash-command", query: "" });
    const active = (highlightedItemId: string | null) =>
      resolveComposerMenuActiveItemId({
        items,
        highlightedItemId,
        currentSearchKey: "slash-command:",
        highlightedSearchKey: "slash-command:",
        needsChoice,
      });

    expect(active(null)).toBeNull();
    expect(active("second")).toBe("second");
    expect(composerMenuNeedsChoice({ kind: "slash-command", query: "re" })).toBe(false);
    expect(composerMenuNeedsChoice({ kind: "path", query: "" })).toBe(false);
    expect(composerMenuNeedsChoice(null)).toBe(false);
  });

  it("preserves the highlighted item within the same query", () => {
    expect(
      resolveComposerMenuActiveItemId({
        items,
        highlightedItemId: "second",
        currentSearchKey: "skill:u",
        highlightedSearchKey: "skill:u",
      }),
    ).toBe("second");
  });

  it("resets to the top result when the query changes", () => {
    expect(
      resolveComposerMenuActiveItemId({
        items,
        highlightedItemId: "second",
        currentSearchKey: "skill:ui",
        highlightedSearchKey: "skill:u",
      }),
    ).toBe("top");
  });

  it("falls back to the first item when the highlighted item disappears", () => {
    expect(
      resolveComposerMenuActiveItemId({
        items,
        highlightedItemId: "missing",
        currentSearchKey: "skill:ui",
        highlightedSearchKey: "skill:ui",
      }),
    ).toBe("top");
  });
});
