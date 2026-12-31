import { describe, expect, it } from "vite-plus/test";

import { tabScrollCorrection } from "./activeTabVisibility";

describe("tabScrollCorrection", () => {
  const viewport = { left: 100, right: 400 };

  it("leaves a tab that is clear of the edge fade alone", () => {
    expect(tabScrollCorrection(viewport, { left: 124, right: 224 })).toBe(0);
    expect(tabScrollCorrection(viewport, { left: 276, right: 376 })).toBe(0);
  });

  it("scrolls back or forward by exactly the hidden part", () => {
    expect(tabScrollCorrection(viewport, { left: 60, right: 160 })).toBe(-64);
    expect(tabScrollCorrection(viewport, { left: 350, right: 450 })).toBe(74);
  });

  it("shows the start of a tab that is wider than the strip", () => {
    expect(tabScrollCorrection({ left: 0, right: 120 }, { left: 30, right: 130 })).toBe(6);
  });
});
