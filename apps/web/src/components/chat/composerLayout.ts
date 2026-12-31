import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * - `classic`: the full-height box with the run controls in its footer.
 * - `stacked`: text above the buttons, run controls below the box.
 * - `inline`: text and buttons on one line, run controls below the box.
 */
export type ComposerLayout = "classic" | "stacked" | "inline";

/** The most compact layout that the composer's state allows, before its text is considered. */
export function resolveComposerLayoutBase(input: {
  isInConversation: boolean;
  isNarrow: boolean;
  needsFullFooter: boolean;
  hasAttachmentsOrContexts: boolean;
}): ComposerLayout {
  if (!input.isInConversation || input.isNarrow || input.needsFullFooter) return "classic";
  return input.hasAttachmentsOrContexts ? "stacked" : "inline";
}

/**
 * One line of composer text is 22.75px high at every width where `inline` is
 * used. Inline chips can make it a little higher, and two lines are 45.5px.
 */
const WRAPPED_TEXT_MIN_HEIGHT_PX = 34;

/**
 * Text that does not fit on one line keeps the box stacked until the prompt is
 * empty. Without this, the wider stacked line could hold the text again and
 * the box would switch layout on every keystroke. The latch belongs to one
 * thread or draft, so another thread never starts out stacked because of it.
 */
export function useComposerLayout(input: {
  base: ComposerLayout;
  targetKey: string;
  prompt: string;
  editorFrameRef: RefObject<HTMLElement | null>;
}): ComposerLayout {
  const { base, targetKey, prompt, editorFrameRef } = input;
  const [stackedTargetKey, setStackedTargetKey] = useState<string | null>(null);

  const isStackedByText =
    prompt.length > 0 && (prompt.includes("\n") || stackedTargetKey === targetKey);
  const nextStackedTargetKey = isStackedByText ? targetKey : null;
  if (nextStackedTargetKey !== stackedTargetKey) setStackedTargetKey(nextStackedTargetKey);

  const layout = base === "inline" && isStackedByText ? "stacked" : base;

  useLayoutEffect(() => {
    const frame = editorFrameRef.current;
    if (layout !== "inline" || !frame || typeof ResizeObserver === "undefined") return;
    // The observer reports the height, so typing never reads layout. A new
    // observer always reports once, which covers a switch to a long draft.
    const observer = new ResizeObserver((entries) => {
      const height = entries.at(-1)?.contentRect.height ?? 0;
      if (height >= WRAPPED_TEXT_MIN_HEIGHT_PX) setStackedTargetKey(targetKey);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [editorFrameRef, layout, targetKey]);

  return layout;
}
