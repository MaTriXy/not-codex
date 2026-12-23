// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";
import { isChatShortcutBlocked } from "./chatShortcutLayers";

describe("chat shortcuts with open layers", () => {
  it.each([
    "menu-popup",
    "dialog-popup",
    "media-dialog-popup",
    "alert-dialog-popup",
    "popover-popup",
    "combobox-popup",
    "select-popup",
    "autocomplete-popup",
  ])("leaves shortcuts to an open %s", (slot) => {
    const root = document.createElement("div");
    const popup = document.createElement("div");
    popup.dataset.slot = slot;
    root.append(popup);
    expect(isChatShortcutBlocked("diff.toggle", root)).toBe(true);
    expect(isChatShortcutBlocked("terminal.toggle", root)).toBe(true);
    expect(isChatShortcutBlocked("rightPanel.toggle", root)).toBe(true);
    expect(isChatShortcutBlocked("modelPicker.toggle", root)).toBe(false);
  });

  it("lets a narrow side sheet close itself", () => {
    const root = document.createElement("div");
    const sheet = document.createElement("div");
    sheet.dataset.slot = "sheet-popup";
    root.append(sheet);
    expect(isChatShortcutBlocked("rightPanel.toggle", root)).toBe(false);
    expect(isChatShortcutBlocked("diff.toggle", root)).toBe(false);
  });
});
