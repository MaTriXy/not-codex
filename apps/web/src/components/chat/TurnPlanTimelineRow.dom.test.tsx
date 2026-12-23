// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { TurnPlanTimelineRow } from "./TurnPlanTimelineRow";

it("keeps a long task list navigable with repeated titles on a small screen", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const steps = Array.from({ length: 80 }, (_, i) => ({
    step: i === 1 ? "Verify" + "x".repeat(240) : "Test",
    status:
      i === 0 ? ("completed" as const) : i === 1 ? ("inProgress" as const) : ("pending" as const),
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() => root.render(<TurnPlanTimelineRow steps={steps} />));
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toContain("Expand tasks, 1 of 80 completed");
    expect(button.querySelector<HTMLElement>(".bg-success")?.style.width).toBe("1.25%");
    expect(host.querySelector("ol")).toBeNull();
    act(() => button.click());
    expect(button.getAttribute("aria-label")).toContain("Collapse tasks");
    const list = host.querySelector("ol")!;
    expect(list.tabIndex).toBe(0);
    expect(list.classList.contains("overflow-y-auto")).toBe(true);
    expect(list.classList.contains("overscroll-contain")).toBe(true);
    expect(list.className).toContain("40dvh");
    expect(list.querySelectorAll("li")).toHaveLength(80);
    expect(list.querySelectorAll("li")[1]?.textContent).toContain(steps[1]!.step);
    act(() => button.click());
    expect(host.querySelector("ol")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
