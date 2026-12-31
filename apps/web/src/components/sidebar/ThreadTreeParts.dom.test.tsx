// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ThreadChildMark, ThreadTreeLines, ThreadTreeToggle } from "./ThreadTreeParts";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("toggles without opening the row and names what is hidden", () => {
  const onToggle = vi.fn();
  const onRowClick = vi.fn();
  act(() =>
    root.render(
      <div onClick={onRowClick}>
        <ThreadTreeToggle childCount={2} collapsed hiddenStatus="input" onToggle={onToggle} />
      </div>,
    ),
  );
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.getAttribute("aria-label")).toBe("Show 2 child threads (Input)");
  expect(button.textContent).toBe("2Input");
  act(() => button.click());
  expect(onToggle).toHaveBeenCalledOnce();
  expect(onRowClick).not.toHaveBeenCalled();
});

it("shows a running child as a dot and an open family without one", () => {
  act(() =>
    root.render(
      <ThreadTreeToggle childCount={1} collapsed hiddenStatus="working" onToggle={() => {}} />,
    ),
  );
  expect(host.querySelector("button")!.title).toBe("Show 1 child thread (Working)");
  expect(host.textContent).toBe("1");
  expect(host.querySelector(".bg-current")).not.toBeNull();
  act(() =>
    root.render(
      <ThreadTreeToggle childCount={1} collapsed={false} hiddenStatus={null} onToggle={() => {}} />,
    ),
  );
  expect(host.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector(".bg-current")).toBeNull();
});

it("draws lines only for nested rows and names a detached child's parent", () => {
  act(() => root.render(<ThreadTreeLines depth={0} rails={0} />));
  expect(host.childElementCount).toBe(0);
  act(() => root.render(<ThreadTreeLines depth={2} rails={0b10} />));
  // The first level carries on, the second ends here, plus the arm to the row.
  expect(host.firstElementChild!.childElementCount).toBe(3);
  act(() => root.render(<ThreadChildMark parentTitle="Plan the release" />));
  expect(host.querySelector("[role=img]")!.getAttribute("aria-label")).toBe(
    "Child of Plan the release",
  );
});
