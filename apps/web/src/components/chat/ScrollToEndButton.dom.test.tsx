// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ScrollToEndButton } from "./ScrollToEndButton";

it("keeps its arrow and name while work runs, and leaves the tab order when hidden", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onScrollToEnd = vi.fn();
  const render = (visible: boolean, isWorking: boolean) =>
    act(() =>
      root.render(
        <ScrollToEndButton
          visible={visible}
          isWorking={isWorking}
          bottom={12}
          onScrollToEnd={onScrollToEnd}
        />,
      ),
    );
  try {
    render(true, false);
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Scroll to end");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.querySelector("[data-working-dots]")).toBeNull();
    act(() => button.click());
    expect(onScrollToEnd).toHaveBeenCalledOnce();

    render(true, true);
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.querySelector("[data-working-dots]")).not.toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Scroll to end");

    render(false, true);
    // The same element fades out, so it must be inert at once.
    expect(host.querySelector("button")).toBe(button);
    expect(host.firstElementChild!.hasAttribute("inert")).toBe(true);
    expect(host.firstElementChild!.classList.contains("hidden")).toBe(true);
    expect(button.classList.contains("pointer-events-auto")).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
