import { registerCustomTheme, resolveTheme } from "@pierre/diffs";

export const DIFF_THEME_NAMES = {
  light: "pierre-light",
  dark: "notcodex-dark",
} as const;

export type DiffThemeName = (typeof DIFF_THEME_NAMES)[keyof typeof DIFF_THEME_NAMES];

export function resolveDiffThemeName(theme: "light" | "dark"): DiffThemeName {
  return theme === "dark" ? DIFF_THEME_NAMES.dark : DIFF_THEME_NAMES.light;
}

/**
 * The bundled dark theme draws comments and punctuation at 2.7:1 to 3.6:1 on
 * our code surfaces. These greys reach 4.5:1 on every built-in dark palette and
 * keep punctuation a step quieter than comments.
 */
const READABLE_DARK_TOKENS: Readonly<Record<string, string>> = {
  "#737373": "#a3a3a3",
  "#636363": "#9b9b9b",
};

type CodeTheme = Awaited<ReturnType<typeof resolveTheme>>;

export async function loadReadableDarkCodeTheme(): Promise<CodeTheme> {
  const base = await resolveTheme("pierre-dark");
  return {
    ...base,
    name: DIFF_THEME_NAMES.dark,
    settings: base.settings.map((rule) => {
      const foreground = rule.settings.foreground;
      const readable = foreground && READABLE_DARK_TOKENS[foreground.toLowerCase()];
      return readable ? { ...rule, settings: { ...rule.settings, foreground: readable } } : rule;
    }),
  };
}

// Registered under its own name, so highlight caches keyed by theme name and the
// diff workers, which receive resolved themes, all pick up the same colors.
registerCustomTheme(DIFF_THEME_NAMES.dark, loadReadableDarkCodeTheme);
