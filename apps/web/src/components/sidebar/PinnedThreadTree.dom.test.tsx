// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { PinnedThreadTree } from "./PinnedThreadTree";
import type { ThreadTreeRow } from "./threadTree.logic";

const ROW_HEIGHT = 80;
const row = (key: string, parentKey: string | null = null): ThreadTreeRow<string> => ({
  thread: key,
  key,
  parentKey,
  depth: parentKey === null ? 0 : 1,
  rails: 0,
  childCount: 0,
  collapsed: false,
  hiddenStatus: null,
});
const rows = [row("top"), row("parent"), row("child-1", "parent"), row("child-2", "parent")];

const onDrop = vi.fn();
const onDraggingChange = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const card = (key: string) => host.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
/** The element that dnd-kit moves for this row. */
const family = (key: string) => card(key).parentElement!.parentElement!;
const pointer = (target: EventTarget, type: string, clientY: number) =>
  act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, clientX: 10, clientY }),
    );
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onDrop.mockReset();
  onDraggingChange.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  // happy-dom has no layout: stack the cards, and let a family span its cards.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const cards = [...host.querySelectorAll("[data-thread-item]")];
      const own = cards.filter((item) => this.contains(item));
      const top = own.length > 0 ? cards.indexOf(own[0]!) * ROW_HEIGHT : 0;
      return new DOMRect(0, top, 200, own.length * ROW_HEIGHT);
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW_HEIGHT);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <ul>
        <PinnedThreadTree
          rows={rows}
          reorderableKeys={new Set(rows.map(({ key }) => key))}
          renderRow={({ key }, dragListeners) => (
            <li key={key} data-thread-item data-key={key} {...dragListeners}>
              {key}
            </li>
          )}
          onDrop={onDrop}
          onDraggingChange={onDraggingChange}
        />
      </ul>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("adds no list levels for assistive tech", () => {
  const list = host.querySelector("ul")!;
  for (const wrapper of list.querySelectorAll("ul, li:not([data-thread-item])")) {
    expect(wrapper.getAttribute("role")).toBe("none");
  }
});

it("moves the children with their parent and reports the drop once", async () => {
  await pointer(card("parent"), "pointerdown", 100);
  await pointer(document, "pointermove", 90);
  await pointer(document, "pointermove", 50);
  expect(onDraggingChange.mock.calls).toEqual([[true]]);
  expect(family("parent").style.transform).toBe("translate3d(0px, -50px, 0)");
  expect(family("parent").contains(card("child-1"))).toBe(true);
  expect(family("parent").contains(card("child-2"))).toBe(true);
  // The children keep their place in the family.
  expect(family("child-1").style.transform).toBe("");
  // The row it passed makes room for the whole family.
  expect(family("top").style.transform).toBe("translate3d(0px, 240px, 0)");

  await pointer(document, "pointerup", 50);
  expect(onDrop.mock.calls).toEqual([["parent", "top"]]);
  expect(onDraggingChange.mock.calls).toEqual([[true], [false]]);
});

it("puts the family back when the drag is cancelled", async () => {
  await pointer(card("parent"), "pointerdown", 100);
  await pointer(document, "pointermove", 50);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }));
  });
  expect(onDrop).not.toHaveBeenCalled();
  expect(onDraggingChange.mock.calls).toEqual([[true], [false]]);
  expect(family("parent").style.transform).toBe("");
  expect(family("top").style.transform).toBe("");
});

it("drags a child among its siblings and leaves the parent in place", async () => {
  await pointer(card("child-2"), "pointerdown", 250);
  await pointer(document, "pointermove", 240);
  await pointer(document, "pointermove", 180);
  expect(family("child-2").style.transform).toBe("translate3d(0px, -70px, 0)");
  expect(family("parent").style.transform).toBe("");
  await pointer(document, "pointerup", 180);
  expect(onDrop.mock.calls).toEqual([["child-2", "child-1"]]);
});
