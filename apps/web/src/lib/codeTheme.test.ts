import { getSharedHighlighter } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import {
  EMBER_THEME,
  getStandardThemeColors,
  getThemeColorsForMode,
  GROVE_THEME,
  IRIS_THEME,
  NOT_CODEX_THEME,
  OCEAN_THEME,
  themeColorToHex,
} from "../themePalette";
import { resolveDiffThemeName } from "./codeTheme";

function luminance(hex: string): number {
  return [1, 3, 5]
    .map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
}

function contrastRatio(first: string, second: string): number {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

const DARK_CODE_BACKGROUNDS = [
  getStandardThemeColors("dark"),
  ...[NOT_CODEX_THEME, GROVE_THEME, OCEAN_THEME, EMBER_THEME, IRIS_THEME].map(
    (theme) => getThemeColorsForMode(theme, "dark")!,
  ),
].map((colors) => themeColorToHex(colors.codeBackground)!);

describe("dark code theme", () => {
  it("renders comments and punctuation readably on every built-in dark code surface", async () => {
    const theme = resolveDiffThemeName("dark");
    const highlighter = await getSharedHighlighter({
      themes: [theme, resolveDiffThemeName("light")],
      langs: ["typescript"],
      preferredHighlighter: "shiki-js",
    });
    const tokens = highlighter
      .codeToTokensBase("call(value); // note", { lang: "typescript", theme })
      .flat();
    const colorOf = (text: string) =>
      tokens.find((token) => token.content.includes(text))!.color!.toLowerCase();

    for (const background of DARK_CODE_BACKGROUNDS) {
      expect(contrastRatio(colorOf("note"), background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colorOf(";"), background)).toBeGreaterThanOrEqual(4.5);
    }
    // Other tokens keep the bundled theme's colors.
    expect(colorOf("call")).toBe("#9d6afb");
  });
});
