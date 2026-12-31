import { type RefObject, useLayoutEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";

/**
 * A conversation's composer rests on one line: the text between Attach and the run controls.
 * The body keeps its full width, so menus anchored to it do too, and the footer lies over its
 * ends. The controls get a fixed share because they measure their host to decide what fits.
 */
export const ONE_LINE_COMPOSER_CLASS = [
  "relative",
  "[&>[data-chat-composer-body]]:min-h-12 [&>[data-chat-composer-body]]:py-3!",
  "[&>[data-chat-composer-body]]:ps-12! [&>[data-chat-composer-body]]:pe-[46%]!",
  "[&_[data-testid=composer-editor]]:min-h-0!",
  // A suggested prompt carries its Tab button and may wrap, because it must stay readable.
  "[&_.text-placeholder:not(:has(button))]:truncate",
  "[&>[data-chat-composer-footer]]:pointer-events-none [&>[data-chat-composer-footer]]:absolute",
  "[&>[data-chat-composer-footer]]:inset-x-0 [&>[data-chat-composer-footer]]:bottom-0",
  "[&>[data-chat-composer-footer]>*]:pointer-events-auto",
  "[&_[data-chat-composer-actions]]:ms-auto [&_[data-chat-composer-actions]]:w-[45%]",
  "[&_[data-chat-composer-actions]]:flex-none!",
].join(" ");

/** Whether the composer's state leaves room for one line, before its text is considered. */
export function canComposerRestOnOneLine(input: {
  isInConversation: boolean;
  isNarrow: boolean;
  needsFooter: boolean;
  hasAttachments: boolean;
}): boolean {
  return input.isInConversation && !input.isNarrow && !input.needsFooter && !input.hasAttachments;
}

/**
 * Text that does not fit on one line keeps the full box until the prompt is empty. The full box
 * is wider, so it could fit the text again and the layout would switch on every keystroke. The
 * latch belongs to one thread, so the next thread does not start out in the full box.
 */
export function useComposerOneLine(input: {
  allowed: boolean;
  targetKey: string;
  prompt: string;
  surfaceRef: RefObject<HTMLElement | null>;
}): boolean {
  const { allowed, targetKey, prompt, surfaceRef } = input;
  const [wrappedTargetKey, setWrappedTargetKey] = useState<string | null>(null);

  const isWrapped = prompt.length > 0 && (prompt.includes("\n") || wrappedTargetKey === targetKey);
  const nextWrappedTargetKey = isWrapped ? targetKey : null;
  if (nextWrappedTargetKey !== wrappedTargetKey) setWrappedTargetKey(nextWrappedTargetKey);

  const oneLine = allowed && !isWrapped;

  // oxlint-disable-next-line notcodex/no-unreasoned-state-sync -- observes the editor's height, which only layout knows, to leave one line when the text wraps
  useLayoutEffect(() => {
    const editor = surfaceRef.current?.querySelector<HTMLElement>(
      '[data-testid="composer-editor"]',
    );
    if (!oneLine || !editor) return;
    const style = getComputedStyle(editor);
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const lineHeight = Number.parseFloat(style.lineHeight);
    return observeResize(editor, () => {
      if (editor.clientHeight - padding >= lineHeight * 1.5) setWrappedTargetKey(targetKey);
    });
  }, [oneLine, surfaceRef, targetKey]);

  return oneLine;
}

/** Below this width the text space of the one line cuts off the long hint. */
const LONG_HINT_MIN_WIDTH = 720;

/** Whether the resting line, such as beside an open panel, only has space for a short hint. */
export function useShortComposerHint(
  surfaceRef: RefObject<HTMLElement | null>,
  oneLine: boolean,
): boolean {
  const [isNarrow, setIsNarrow] = useState(false);

  // oxlint-disable-next-line notcodex/no-unreasoned-state-sync -- observes the message box's width, which only layout knows
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!oneLine || !surface) return;
    return observeResize(surface, () => {
      setIsNarrow(surface.clientWidth < LONG_HINT_MIN_WIDTH);
    });
  }, [oneLine, surfaceRef]);

  return oneLine && isNarrow;
}
