import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "Duplicating a theme keeps its light and dark palettes",
  WEB,
  async ({ notcodex, app, screen, browser }) => {
    await notcodex.project("demo");
    await notcodex.open("/settings/appearance");

    // The standard theme has no stored definition, so its copy takes its palettes another way.
    for (const name of ["Grove", "Not Codex"]) {
      await screen.getByRole("button", `Duplicate ${name}`, { exact: true }).tap();
      await browser
        .locator("[data-theme-editor-panel]")
        .getByRole("button", "Create theme", { exact: true })
        .tap();

      await expect(screen.getByRole("button", `Use ${name} copy light mode`)).toBeVisible();
      await app.screenshot(`duplicated-${name}`);
      await expect(screen.getByRole("button", `Use ${name} copy dark mode`)).toBeVisible();
    }
  },
);
