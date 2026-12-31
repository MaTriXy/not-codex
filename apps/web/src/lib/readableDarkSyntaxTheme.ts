import { getResolvedOrResolveTheme, registerCustomTheme } from "@pierre/diffs";

/** pierre-dark with comments and punctuation that read on every built-in dark palette. */
export const READABLE_DARK_THEME_NAME = "notcodex-dark";

/**
 * pierre-dark draws comments and punctuation at 2.7:1 to 3.6:1 on our code surfaces. These greys
 * reach 4.5:1 and keep punctuation a step quieter than comments.
 */
const READABLE_DARK_COLORS: Readonly<Record<string, string>> = {
  "#737373": "#a3a3a3",
  "#636363": "#9b9b9b",
};

function readableDarkSyntaxColor(color: string): string {
  return READABLE_DARK_COLORS[color.toLowerCase()] ?? color;
}

registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const { zed: base } = await getResolvedOrResolveTheme("pierre-dark", "highlights");
    if (!base) throw new Error("pierre-dark has no Highlights palette");
    const syntax = Object.fromEntries(
      Object.entries(base.style.syntax ?? {}).map(([scope, style]) => [
        scope,
        typeof style === "string"
          ? readableDarkSyntaxColor(style)
          : style.color
            ? { ...style, color: readableDarkSyntaxColor(style.color) }
            : style,
      ]),
    );
    return { ...base, name: READABLE_DARK_THEME_NAME, style: { ...base.style, syntax } };
  },
  "zed",
);

// Shiki draws the code where Highlights cannot, such as an editor without the worker pool.
registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const { textmate: base } = await getResolvedOrResolveTheme("pierre-dark");
    if (!base) throw new Error("pierre-dark has no Shiki palette");
    const settings = base.settings.map((rule) =>
      rule.settings.foreground === undefined
        ? rule
        : {
            ...rule,
            settings: {
              ...rule.settings,
              foreground: readableDarkSyntaxColor(rule.settings.foreground),
            },
          },
    );
    return { ...base, name: READABLE_DARK_THEME_NAME, settings, tokenColors: settings };
  },
  "textmate",
);
