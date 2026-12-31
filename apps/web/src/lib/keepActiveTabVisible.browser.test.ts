import { expect, it, vi } from "vite-plus/test";

import { keepActiveTabVisible } from "./keepActiveTabVisible";

function mountStrip() {
  const viewport = document.createElement("div");
  viewport.style.cssText = "display:flex;width:400px;overflow:auto";
  for (const active of [false, false, true]) {
    const tab = document.createElement("div");
    tab.style.cssText = "flex:none;width:130px;height:20px";
    if (active) tab.dataset.activeTab = "true";
    viewport.append(tab);
  }
  document.body.append(viewport);
  const stop = keepActiveTabVisible(viewport);
  const activeTab = viewport.querySelector("[data-active-tab]")!;
  return {
    viewport,
    hiddenWidth: () =>
      activeTab.getBoundingClientRect().right - viewport.getBoundingClientRect().right,
    [Symbol.dispose]() {
      stop();
      viewport.remove();
    },
  };
}

it("keeps the whole active tab visible when the strip gets narrower", async () => {
  using strip = mountStrip();
  strip.viewport.style.width = "200px";
  expect(strip.hiddenWidth()).toBeGreaterThan(0);
  await vi.waitFor(() => expect(strip.hiddenWidth()).toBeLessThanOrEqual(1));
});
