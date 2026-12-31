import { getResolvedOrResolveTheme } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import { DIFF_THEME_NAMES } from "./diffRendering";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("the dark code theme", () => {
  it("draws comments and punctuation at 4.5:1 or more on dark code", async () => {
    const theme = await getResolvedOrResolveTheme(DIFF_THEME_NAMES.dark, "highlights");
    const syntax = theme.zed?.style.syntax ?? {};
    for (const scope of ["comment", "punctuation"]) {
      const style = syntax[scope];
      const color = typeof style === "string" ? style : style?.color;
      // #2a2a2a is lighter than the code surface of every built-in dark palette.
      const contrast = (luminance(color ?? "#000000") + 0.05) / (luminance("#2a2a2a") + 0.05);
      expect(contrast, scope).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("has the same comment color for Shiki, which some editors use", async () => {
    const theme = await getResolvedOrResolveTheme(DIFF_THEME_NAMES.dark);
    const comment = theme.textmate?.settings.find((rule) => rule.scope?.includes("comment"));
    expect(comment?.settings.foreground).toBe("#a3a3a3");
  });
});
