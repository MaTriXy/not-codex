// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { focusEffortByKey } from "./TraitsPicker";

it("focuses the typed effort label first, then cycles by physical key without activating a level", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const click = vi.fn();
  const key = (key: string, code: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      code,
      ...options,
    });
    act(() => {
      document.activeElement!.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  try {
    act(() =>
      root.render(
        <div onKeyDownCapture={focusEffortByKey}>
          <button data-effort-level="Low">Low</button>
          <button data-effort-level="High" aria-disabled>
            Unavailable
          </button>
          <button data-effort-level="High" onClick={click}>
            High
          </button>
          <button data-effort-level="Highest" onClick={click}>
            Highest
          </button>
          <button data-effort-level="Максимум">Максимум</button>
        </div>,
      ),
    );
    host.querySelector("button")!.focus();
    expect(key("י", "KeyH")).toBe(true);
    expect(document.activeElement?.textContent).toBe("High");
    expect(key("י", "KeyH")).toBe(true);
    expect(document.activeElement?.textContent).toBe("Highest");
    expect(key("м", "KeyH")).toBe(true);
    expect(document.activeElement?.textContent).toBe("Максимум");
    expect(key("י", "KeyH", { ctrlKey: true })).toBe(false);
    expect(key("י", "KeyH", { isComposing: true })).toBe(false);
    expect(key("l", "KeyH")).toBe(false);
    expect(key("Dead", "KeyH")).toBe(false);
    expect(document.activeElement?.textContent).toBe("Максимум");
    expect(click).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
