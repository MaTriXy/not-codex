// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { ComposerActivityRow } from "./ComposerActivityStatus";

const notice: ComposerBannerStackItem = {
  id: "version",
  title: "Update available",
  variant: "info",
  icon: null,
  actions: <button type="button">Update</button>,
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("focuses the next notice on activation and returns focus to the peek on Escape", () => {
  act(() =>
    root.render(
      <ComposerBannerStack
        items={[
          notice,
          {
            id: "sync",
            variant: "default",
            priority: "activity",
            content: <ComposerActivityRow phase="syncing" />,
          },
        ]}
      />,
    ),
  );
  const peek = host.querySelector<HTMLButtonElement>('[aria-label="Show other notices"]')!;
  const update = host.querySelector<HTMLButtonElement>('[aria-label="Other notices"] button')!;
  const sync = host.querySelector<HTMLElement>("[data-composer-sync-status]")!;
  expect(sync.closest('[data-composer-banner-surface="attached"]')).toBeTruthy();
  act(() => {
    sync.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  expect(peek.getAttribute("aria-expanded")).toBe("false");
  act(() => peek.click());
  expect(peek.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(update);
  act(() => {
    update.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(peek.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(peek);
});

it("allows a new notice with the same id to be dismissed after an earlier attempt", () => {
  vi.useFakeTimers();
  const onDismiss = vi.fn();
  const render = (title: string) =>
    act(() => root.render(<ComposerBannerStack items={[{ ...notice, title, onDismiss }]} />));
  const dismiss = () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss warning"]')!;
  render("First attempt");
  act(() => dismiss().click());
  expect(dismiss().disabled).toBe(true);
  act(() => {
    vi.advanceTimersByTime(250);
  });
  render("Second attempt");
  expect(dismiss().disabled).toBe(false);
  act(() => dismiss().click());
  act(() => {
    vi.advanceTimersByTime(250);
  });
  expect(onDismiss).toHaveBeenCalledTimes(2);
});
