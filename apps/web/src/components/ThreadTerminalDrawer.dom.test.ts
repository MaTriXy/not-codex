// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { terminalThemeFromApp } from "./ThreadTerminalDrawer";

let drawer: HTMLDivElement;

beforeEach(() => {
  drawer = document.body.appendChild(document.createElement("div"));
  drawer.className = "thread-terminal-drawer";
});

afterEach(() => {
  drawer.remove();
  document.documentElement.removeAttribute("class");
});

describe("terminalThemeFromApp", () => {
  it.each(["light", "dark"])("uses the theme cursor and selection roles in %s mode", (mode) => {
    document.documentElement.classList.add(mode);
    drawer.style.setProperty("--terminal-cursor", "rgb(219 39 119)");
    drawer.style.setProperty("--terminal-selection-background", "rgb(0 128 255 / 40%)");

    expect(terminalThemeFromApp(drawer)).toMatchObject({
      cursor: "#db2777",
      selectionBackground: "#0080ff66",
    });
  });

  it("keeps the built-in colors when a role is missing or not a literal color", () => {
    drawer.style.setProperty("--terminal-cursor", "color-mix(in srgb, red, blue)");
    expect(terminalThemeFromApp(drawer)).toMatchObject({
      cursor: "rgb(38, 56, 78)",
      selectionBackground: "rgba(37, 63, 99, 0.2)",
    });

    document.documentElement.classList.add("dark");
    expect(terminalThemeFromApp(drawer)).toMatchObject({
      cursor: "rgb(180, 203, 255)",
      selectionBackground: "rgba(180, 203, 255, 0.25)",
    });
  });
});
