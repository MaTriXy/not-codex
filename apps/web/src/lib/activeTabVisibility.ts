/** Matches the ScrollArea `--fade-size` (1.5rem), so the edge fade does not cover the tab. */
const EDGE_FADE_PX = 24;

type HorizontalEdges = Readonly<{ left: number; right: number }>;

/**
 * How far a horizontal strip must scroll to show a tab clear of the edge fade.
 * Zero when the tab is already clear. A tab wider than the strip aligns to its
 * left edge, where the title starts.
 */
export function tabScrollCorrection(
  viewport: HorizontalEdges,
  tab: HorizontalEdges,
  inset = EDGE_FADE_PX,
): number {
  const left = viewport.left + inset;
  const right = viewport.right - inset;
  if (tab.left < left || tab.right - tab.left > right - left) return tab.left - left;
  return Math.max(0, tab.right - right);
}

/** Scroll the strip only when its active tab is clipped. */
export function keepActiveTabVisible(viewport: HTMLElement): void {
  const tab = viewport.querySelector<HTMLElement>("[data-active-tab='true']");
  if (!tab) return;
  const correction = tabScrollCorrection(
    viewport.getBoundingClientRect(),
    tab.getBoundingClientRect(),
  );
  // Sub-pixel differences are layout rounding, not clipping.
  if (Math.abs(correction) >= 1) viewport.scrollLeft += correction;
}
