import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "A moved draft loads the workspace default of a project it has never opened",
  WEB,
  async ({ notcodex, app, browser, screen }) => {
    await notcodex.project("checkout-project", {
      "t3.json": JSON.stringify({ defaultThreadEnvMode: "local" }),
    });
    await notcodex.open();
    const picker = browser.locator("[data-draft-project-trigger]");
    const workspace = browser.locator('[data-composer-shortcut="composer.workspace"]');
    await picker.filter({ hasText: "checkout-project" }).waitFor();
    await screen.getByRole("textbox").fill("Plan the implementation");

    await notcodex.project("worktree-project", {
      "t3.json": JSON.stringify({ defaultThreadEnvMode: "worktree" }),
    });
    await picker.tap();
    await screen.getByRole("option", "worktree-project", { exact: true }).tap();
    await picker.filter({ hasText: "worktree-project" }).waitFor();
    await app.screenshot("workspace-after-moving-draft");
    await expect(workspace).toContainText("New worktree");
  },
);
