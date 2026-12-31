import { describe, expect, it } from "vite-plus/test";

import { resolveWindowPlacement, type SavedWindowState } from "./windowPlacement.ts";

const laptop = { x: 0, y: 25, width: 1440, height: 875 };
const external = { x: 1440, y: 0, width: 2560, height: 1400 };
const saved = (state: Partial<SavedWindowState>): SavedWindowState => ({
  width: 1200,
  height: 800,
  position: { x: 100, y: 50 },
  maximized: false,
  ...state,
});
const resolve = (
  state: SavedWindowState | null,
  options: Partial<Parameters<typeof resolveWindowPlacement>[0]> = {},
) =>
  resolveWindowPlacement({
    primary: laptop,
    workAreas: [laptop, external],
    saved: state,
    canPosition: true,
    ...options,
  });

describe("resolveWindowPlacement", () => {
  it("uses a proportional size on first run", () => {
    expect(resolve(null)).toEqual({ width: 1267, height: 788, maximized: false });
  });

  it("does not trust an empty or unreadable display", () => {
    const broken = { x: 0, y: 0, width: 1, height: 1 };
    for (const primary of [broken, null]) {
      expect(resolve(null, { primary, workAreas: [broken] })).toEqual({
        width: 1100,
        height: 780,
        maximized: false,
      });
      expect(resolve(saved({}), { primary, workAreas: [broken] })).toEqual({
        width: 1200,
        height: 800,
        maximized: false,
      });
    }
  });

  it("caps the first size on a very wide display and fits a very small one", () => {
    expect(resolve(null, { primary: { x: 0, y: 0, width: 5120, height: 1400 } })).toEqual({
      width: 1680,
      height: 1100,
      maximized: false,
    });
    expect(resolve(null, { primary: { x: 0, y: 0, width: 800, height: 560 } })).toMatchObject({
      width: 800,
      height: 560,
    });
  });

  it("restores visible bounds untouched, including across displays", () => {
    expect(resolve(saved({}))).toEqual(saved({}));
    const spanning = saved({ position: { x: 1000, y: 40 }, maximized: true });
    expect(resolve(spanning)).toEqual(spanning);
    const snapped = saved({ position: { x: -7, y: 25 } });
    expect(resolve(snapped)).toEqual(snapped);
  });

  it("drops the position when its display is gone", () => {
    expect(
      resolve(saved({ width: 2000, position: { x: 1500, y: 50 } }), { workAreas: [laptop] }),
    ).toEqual({ width: 1440, height: 800, maximized: false });
  });

  it("moves a mostly hidden window back onto its display", () => {
    expect(resolve(saved({ position: { x: -1000, y: 700 } }))).toEqual({
      width: 1200,
      height: 800,
      position: { x: 0, y: 100 },
      maximized: false,
    });
  });

  it("moves a window back when only its drag strip is off-screen", () => {
    // 760 of 800 pixels are visible, but the display above is gone.
    expect(resolve(saved({ position: { x: 100, y: -15 } }), { workAreas: [laptop] })).toEqual(
      saved({ position: { x: 100, y: 25 } }),
    );
  });

  it("repairs a size that is too small or too large", () => {
    expect(resolve(saved({ width: -5, height: 0 }))).toMatchObject({ width: 840, height: 620 });
    expect(
      resolve(saved({ width: 3000, height: 1390, position: { x: 0, y: 25 } }), {
        workAreas: [laptop],
      }),
    ).toMatchObject({ width: 1440, height: 875, position: { x: 0, y: 25 } });
  });

  it("restores only size and maximized state when it cannot position windows", () => {
    expect(resolve(saved({ width: 2000, maximized: true }), { canPosition: false })).toEqual({
      width: 2000,
      height: 800,
      maximized: true,
    });
  });
});
