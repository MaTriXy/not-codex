import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ notcodex, app, screen }) => {
    const project = await notcodex.project("demo");
    const thread = await notcodex.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await notcodex.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
