import { expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import { isWaylandSession } from "./ElectronScreen.ts";

it("detects Wayland from the session, unless a switch selects the platform", () => {
  const wayland = { WAYLAND_DISPLAY: "wayland-1" };
  const detect = (input: Partial<Parameters<typeof isWaylandSession>[0]>) =>
    isWaylandSession({ platform: "linux", env: {}, ozonePlatform: "", ...input });

  expect(detect({})).toBe(false);
  expect(detect({ env: wayland })).toBe(true);
  expect(detect({ env: { XDG_SESSION_TYPE: "wayland" } })).toBe(true);
  expect(detect({ env: wayland, ozonePlatform: "x11" })).toBe(false);
  expect(detect({ ozonePlatform: "wayland" })).toBe(true);
  expect(detect({ env: wayland, platform: "win32" })).toBe(false);
});
