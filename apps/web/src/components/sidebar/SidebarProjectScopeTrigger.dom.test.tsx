// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Combobox } from "../ui/combobox";
import { SidebarProjectScopeTrigger } from "./SidebarProjectScopeTrigger";

it("names the active project and restores keyboard focus after clearing the filter", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  function Header() {
    const [name, setName] = useState<string | undefined>("מסמכים");
    return (
      <Combobox>
        <SidebarProjectScopeTrigger name={name} onClear={() => setName(undefined)} />
      </Combobox>
    );
  }
  try {
    act(() => root.render(<Header />));
    const trigger = host.querySelector<HTMLButtonElement>('[data-slot="combobox-trigger"]')!;
    expect(trigger.getAttribute("aria-label")).toContain("מסמכים");
    const clear = host.querySelector<HTMLButtonElement>('[aria-label="Show all projects"]')!;
    act(() => {
      clear.focus();
      clear.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    });
    expect(trigger.textContent).toContain("All projects");
    expect(host.querySelector('[aria-label="Show all projects"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).not.toBe("true");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
