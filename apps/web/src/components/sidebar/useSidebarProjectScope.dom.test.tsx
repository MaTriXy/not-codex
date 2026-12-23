// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useSidebarProjectScope } from "./useSidebarProjectScope";

it("preserves this tab's scope through reloads and delayed reconnects, including All projects", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  let root = createRoot(host);
  const groups = new Map([
    ["alpha", 1],
    ["beta", 2],
  ]);
  function Header({ ready }: { ready: boolean }) {
    const [scope, select] = useSidebarProjectScope(ready ? groups : new Map());
    return <button onClick={() => select(scope ? null : "alpha")}>{scope ?? "all"}</button>;
  }
  const render = (ready = true) => act(() => root.render(<Header ready={ready} />));
  const reload = () => {
    act(() => root.unmount());
    root = createRoot(host);
    render();
  };
  try {
    render();
    act(() => host.querySelector("button")!.click());
    expect(host.textContent).toBe("alpha");
    const key = "notcodex:sidebar-project-scope:v1";
    window.localStorage.setItem(key, "beta");
    reload();
    expect(host.textContent).toBe("alpha");
    render(false);
    expect(host.textContent).toBe("all");
    render();
    expect(host.textContent).toBe("alpha");
    act(() => host.querySelector("button")!.click());
    window.localStorage.setItem(key, "beta");
    reload();
    expect(host.textContent).toBe("all");
    window.sessionStorage.removeItem(key);
    reload();
    expect(host.textContent).toBe("beta");
  } finally {
    act(() => root.unmount());
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  }
});
