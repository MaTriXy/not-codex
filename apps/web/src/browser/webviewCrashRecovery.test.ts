import type { DesktopPreviewTabState } from "@notcodex/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createGuestRecovery } from "./webviewCrashRecovery";

function state(
  webContentsId: number | null,
  url: string,
  kind: "Success" | "Loading" = "Success",
): DesktopPreviewTabState {
  return {
    tabId: "tab",
    webContentsId,
    navStatus: { kind, url, title: "" },
    canGoBack: false,
    canGoForward: false,
    zoomFactor: 1,
    controller: "none",
    updatedAt: "2026-12-23T00:00:00Z",
  };
}

describe("preview guest recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the last registered address once across crash and destruction notifications", () => {
    const mount = vi.fn();
    const guest = createGuestRecovery(mount);
    guest.attaching(1, "about:blank");
    guest.observe(state(1, "https://first.test/"));
    guest.observe(state(1, "https://next.test/"));
    guest.destroyed("about:blank");
    guest.recover();
    guest.observe(state(null, "https://next.test/"));
    vi.advanceTimersByTime(250);
    expect(mount.mock.calls).toEqual([["https://next.test/"]]);
    guest.attaching(2, "https://next.test/");
    guest.observe(state(1, "https://old.test/"));
    guest.observe(state(null, "https://old.test/"));
    vi.runAllTimers();
    expect(mount).toHaveBeenCalledTimes(1);
    expect(guest.retry()).toBe(false);
  });

  it("limits repeated crashes before registration and lets refresh restart recovery", () => {
    const mount = vi.fn();
    const guest = createGuestRecovery(mount);
    for (const delay of [250, 500, 1000]) {
      guest.destroyed("https://first.test/");
      const count = mount.mock.calls.length;
      vi.advanceTimersByTime(delay - 1);
      expect(mount).toHaveBeenCalledTimes(count);
      vi.advanceTimersByTime(1);
      expect(mount).toHaveBeenCalledTimes(count + 1);
    }
    guest.destroyed("https://first.test/");
    vi.advanceTimersByTime(5000);
    expect(mount).toHaveBeenCalledTimes(3);
    expect(guest.retry()).toBe(true);
    expect(mount).toHaveBeenCalledTimes(4);
    guest.destroyed("https://first.test/");
    vi.advanceTimersByTime(250);
    expect(mount).toHaveBeenCalledTimes(5);
  });

  it("prefers a new address during recovery and stops retrying when the tab closes", () => {
    const mount = vi.fn();
    const guest = createGuestRecovery(mount);
    guest.destroyed("about:blank");
    guest.observe(state(null, "http://localhost:3000/", "Loading"));
    guest.destroyed("http://localhost:3000/");
    guest.cancel();
    vi.runAllTimers();
    expect(mount.mock.calls).toEqual([["http://localhost:3000/"]]);
  });
});
