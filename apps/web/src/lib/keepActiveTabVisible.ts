import { observeResize } from "./observeResize";

/**
 * Scrolls the active tab back into view when the tab strip changes width: the panel got narrower,
 * or the scroll arrows appeared and took the space where the tab's close button was.
 */
export function keepActiveTabVisible(viewport: HTMLElement): () => void {
  // The strip fades out at both ends; a tab that stops there is hard to read.
  viewport.style.scrollPaddingInline = "1.5rem";
  let width = viewport.clientWidth;
  return observeResize(viewport, () => {
    if (viewport.clientWidth === width) return;
    width = viewport.clientWidth;
    viewport
      .querySelector("[data-active-tab='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}
