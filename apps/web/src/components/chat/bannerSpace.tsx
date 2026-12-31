import { observeResize } from "~/lib/observeResize";

const BANNER_SPACE = "--chat-banner-space";

/**
 * The banners lie over the top of the conversation. Their height goes to the conversation's start,
 * so they never cover the first messages of a short thread.
 */
export function reserveBannerSpace(lane: HTMLElement | null) {
  const canvas = lane?.parentElement;
  if (!lane || !canvas) return;
  const stop = observeResize(lane, () => {
    canvas.style.setProperty(BANNER_SPACE, `${lane.offsetHeight}px`);
  });
  return () => {
    stop();
    canvas.style.removeProperty(BANNER_SPACE);
  };
}

export const TIMELINE_BANNER_SPACE = <div className="h-[var(--chat-banner-space,0px)]" />;
