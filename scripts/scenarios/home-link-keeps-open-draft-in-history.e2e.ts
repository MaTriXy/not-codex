/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "Going back once after repeated Not Codex home clicks returns to the thread",
  WEB,
  async ({ notcodex, app, browser, screen }) => {
    const project = await notcodex.project("demo");
    const thread = await notcodex.thread({
      project,
      title: "First work",
      messages: ["First start"],
    });
    await notcodex.open(thread);
    await screen.getByText("First start", { exact: true }).waitFor({ timeout: 60_000 });
    const threadPath = await browser.evaluate(() => location.pathname);

    const home = screen.getByRole("link", "Not Codex home");
    for (let click = 0; click < 4; click++) {
      await home.click();
      await browser.waitForURL(/\/draft\//);
      await browser.locator("[data-draft-project-trigger]").waitFor();
    }

    await browser.back();
    await app.screenshot("after-one-back");
    await expect.poll(() => browser.evaluate(() => location.pathname)).toBe(threadPath);
  },
);
