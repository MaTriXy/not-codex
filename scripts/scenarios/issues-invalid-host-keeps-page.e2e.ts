import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "An invalid host filter keeps the Issues page open",
  WEB,
  async ({ notcodex, app, browser }) => {
    await notcodex.project("demo");
    await notcodex.open("/issues?host=true");

    await app.screenshot("issues-invalid-host");
    await expect(browser.locator("h1")).toHaveText("Issues");
  },
);
