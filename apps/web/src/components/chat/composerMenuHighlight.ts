import type { ComposerTriggerKind } from "../../composer-logic";

/** A bare "/" browses. Nothing is active until the user moves to an item or types a name. */
export function composerMenuNeedsChoice(
  trigger: { readonly kind: ComposerTriggerKind; readonly query: string } | null,
): boolean {
  return trigger?.kind === "slash-command" && trigger.query.trim().length === 0;
}

export function resolveComposerMenuActiveItemId(input: {
  items: ReadonlyArray<{ id: string }>;
  highlightedItemId: string | null;
  currentSearchKey: string | null;
  highlightedSearchKey: string | null;
  needsChoice?: boolean;
}): string | null {
  if (input.items.length === 0) {
    return null;
  }

  if (
    input.currentSearchKey === input.highlightedSearchKey &&
    input.highlightedItemId &&
    input.items.some((item) => item.id === input.highlightedItemId)
  ) {
    return input.highlightedItemId;
  }

  return input.needsChoice ? null : (input.items[0]?.id ?? null);
}
