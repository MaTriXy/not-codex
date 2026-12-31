// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";
import { RightPanelTabs } from "./RightPanelTabs";

const surfaces: RightPanelSurface[] = [
  { id: "diff", kind: "diff" },
  { id: "agents", kind: "agents" },
  { id: "files", kind: "files" },
];

let root: Root;
let host: HTMLDivElement;
let resize: (() => void)[];

beforeEach(() => {
  resize = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        if (target.closest("[data-right-panel-tab-list]")) resize.push(this.callback);
      }
      unobserve() {}
      disconnect() {
        resize = resize.filter((callback) => callback !== this.callback);
      }
    },
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(activeSurfaceId: string, pending: string[] = []) {
  const noop = () => {};
  act(() =>
    root.render(
      <RightPanelTabs
        mode="embedded"
        surfaces={surfaces}
        activeSurfaceId={activeSurfaceId}
        pendingSurfaceIds={new Set(pending)}
        previewSessions={{}}
        terminalLabelsById={new Map()}
        onActivate={noop}
        onCloseSurface={noop}
        onCloseOtherSurfaces={noop}
        onCloseSurfacesToRight={noop}
        onCloseAllSurfaces={noop}
        onCopyFilePath={noop}
        onAddBrowser={noop}
        onAddTerminal={noop}
        onAddDiff={noop}
        onAddFiles={noop}
        onAddAgents={noop}
        liveAgentCount={0}
        browserAvailable
        diffAvailable
        filesAvailable
      >
        <div />
      </RightPanelTabs>,
    ),
  );
}

it("keeps the active tab in view when the panel gets narrower", () => {
  render("files");
  const viewport = host.querySelector<HTMLElement>(
    "[data-right-panel-tab-list] [data-slot='scroll-area-viewport']",
  )!;
  const tab = host.querySelector<HTMLElement>("[data-active-tab='true']")!;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 28));
  vi.spyOn(tab, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(250 - viewport.scrollLeft, 0, 100, 28),
  );

  act(() => resize.forEach((callback) => callback()));
  expect(viewport.scrollLeft).toBe(74);

  act(() => resize.forEach((callback) => callback()));
  expect(viewport.scrollLeft).toBe(74);
});

it("always shows the close button on the active tab and on touch devices", () => {
  render("diff");
  const buttons = [...host.querySelectorAll("[data-active-tab]")].map(
    (tab) => tab.querySelector("button[aria-label^='Close ']")!,
  );
  expect(buttons[0]!.className.split(" ")).toContain("opacity-100");
  expect(buttons[1]!.className.split(" ")).toContain("opacity-0");
  expect(buttons[1]!.className.split(" ")).toContain("pointer-coarse:opacity-100");
});
