import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { NOT_CODEX_CORE_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./notcodex.ts";

test(
  "Quoted single-word search excludes longer message words after an accent",
  WEB,
  async ({ notcodex, app, screen }) => {
    const project = await notcodex.project("demo");
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(NOT_CODEX_CORE_HOME, app.baseUrl);
        yield* client.subscribeServerConfig({}).pipe(
          Stream.filter((event) => {
            const providers =
              event.type === "snapshot"
                ? event.config.providers
                : event.type === "providerStatuses"
                  ? event.payload.providers
                  : [];
            return providers.some(
              (provider) =>
                provider.instanceId === "devReplay" &&
                provider.models?.some((model) => model.slug === "multi-turn"),
            );
          }),
          Stream.runHead,
        );
      }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
    );

    for (const [title, message] of [
      ["Lunch notes", "Cafe\u0301teria"],
      ["Break notes", "Cafe today"],
    ] as const) {
      const thread = await notcodex.thread({ project, title, messages: ["Start"] });
      await notcodex.open(thread);
      await screen.getByText("first fixture turn complete").waitFor();
      const composer = screen.getByRole("textbox");
      await composer.fill(message);
      await composer.press("Enter");
      await screen.getByText("second fixture turn complete").waitFor();
    }

    await screen.getByRole("combobox", "Search threads").fill('"cafe"');
    const results = screen.getByRole("listbox", "Thread search results");
    await results.getByText("Break notes", { exact: true }).waitFor();
    await app.screenshot("quoted-single-word-message-results");
    await expect(results.getByText("Lunch notes", { exact: true })).toHaveCount(0);
  },
);
