import { expect } from "e2e";

import { test, WEB } from "./notcodex.ts";

test(
  "An expanded command shows the JSON line it printed, keys and all",
  WEB,
  async ({ notcodex, app, screen }) => {
    const project = await notcodex.project("demo");
    const thread = await notcodex.thread({
      project,
      title: "JSON output",
      messages: ["Print the JSON"],
      model: "command-output",
    });
    await notcodex.open(thread);

    await expect(screen.getByText("The command printed one JSON line.")).toBeVisible();
    await screen.getByRole("button", "Worked for", { exact: false }).tap();
    await screen.getByRole("button", "node -e", { exact: false }).first().tap();
    await app.screenshot("expanded");
    await expect(screen.getByText('"requestId":"keep-me"', { exact: false })).toBeVisible();
  },
);
