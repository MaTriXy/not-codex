import type { PreviewAutomationOpenInput, PreviewSessionSnapshot } from "@notcodex/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { acquireBrowserSurface } from "../../browser/browserSurfaceStore";
import {
  waitForPreviewReveal,
  previewAutomationOpenNeedsOverlay,
} from "./previewAutomationOpenReadiness";

const snapshot = (navStatus: PreviewSessionSnapshot["navStatus"]): PreviewSessionSnapshot => ({
  threadId: "thread-1",
  tabId: "tab-1",
  navStatus,
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-06-26T00:00:00.000Z",
});

describe("preview automation open readiness", () => {
  it("does not wait for a desktop overlay when opening an empty tab", () => {
    expect(
      previewAutomationOpenNeedsOverlay(
        {} as PreviewAutomationOpenInput,
        snapshot({ _tag: "Idle" }),
      ),
    ).toBe(false);
  });

  it("waits when an empty tab is immediately given a URL", () => {
    expect(
      previewAutomationOpenNeedsOverlay(
        { url: "https://example.com" } as PreviewAutomationOpenInput,
        snapshot({ _tag: "Idle" }),
      ),
    ).toBe(true);
  });

  it("waits for existing tabs that already have rendered content", () => {
    expect(
      previewAutomationOpenNeedsOverlay(
        {} as PreviewAutomationOpenInput,
        snapshot({
          _tag: "Success",
          url: "https://example.com/",
          title: "Example",
        }),
      ),
    ).toBe(true);
  });
});

describe("preview reveal reports", () => {
  it("waits for the requested tab to become visible, even if another tab is visible", async () => {
    const other = acquireBrowserSurface("other");
    const target = acquireBrowserSurface("target");
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    try {
      other.present(rect, true);
      const done = vi.fn();
      const waiting = waitForPreviewReveal("target", 1000).then(done);
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled();
      target.present(rect, true);
      await waiting;
      expect(done).toHaveBeenCalledTimes(1);
      await waitForPreviewReveal("target", 1000);
    } finally {
      target.release();
      other.release();
    }
  });

  it("bounds the wait for a tab which stays hidden", async () => {
    vi.useFakeTimers();
    try {
      const waiting = waitForPreviewReveal("hidden", 50);
      await vi.advanceTimersByTimeAsync(50);
      await waiting;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
