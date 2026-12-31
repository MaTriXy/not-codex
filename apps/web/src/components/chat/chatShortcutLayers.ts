import type { KeybindingCommand } from "@notcodex/contracts";

export const COMPOSER_FLOATING_LAYER_SELECTOR = [
  '[data-slot="popover-popup"]',
  '[data-slot="menu-popup"]',
  '[data-slot="select-popup"]',
  '[data-slot="combobox-popup"]',
  '[data-slot="autocomplete-popup"]',
  // The mobile composer must stay expanded, or its image button cannot take focus back.
  '[data-slot="media-dialog-popup"]',
].join(",");

// A narrow right panel is a sheet. Its own toggle must still close it.
export const CHAT_FLOATING_LAYER_SELECTOR = [
  COMPOSER_FLOATING_LAYER_SELECTOR,
  '[data-slot="dialog"]',
  '[data-slot="dialog-popup"]',
  '[data-slot="alert-dialog-popup"]',
].join(",");

export function isChatShortcutBlocked(command: KeybindingCommand, root: ParentNode): boolean {
  switch (command) {
    case "diff.toggle":
    case "terminal.toggle":
    case "rightPanel.toggle":
      return root.querySelector(CHAT_FLOATING_LAYER_SELECTOR) !== null;
    default:
      return false;
  }
}
