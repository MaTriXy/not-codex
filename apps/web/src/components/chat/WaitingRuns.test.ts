import { MessageId, RunId } from "@notcodex/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { WaitingRuns } from "./WaitingRuns";

describe("WaitingRuns", () => {
  const runs = ["a", "b"].map((id) => ({ runId: RunId.make(id), messageId: MessageId.make(id) }));
  const messages = ["b", "a"].map((id) => ({
    id: MessageId.make(id),
    role: "user" as const,
    text: "prompt " + id,
    streaming: false,
    turnId: null,
    createdAt: "2026-12-23T00:00:00Z",
    updatedAt: "2026-12-23T00:00:00Z",
  }));
  it("orders by release priority and disables cancellation offline", () => {
    const html = renderToStaticMarkup(
      createElement(WaitingRuns, { runs, messages, onCancel: () => undefined, disabled: true }),
    );
    expect(html).toContain("prompt a");
    expect(html.indexOf("prompt a")).toBeLessThan(html.indexOf("prompt b"));
    expect(html).toContain('aria-label="Cancel queued message 2"');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
  it("can show unloaded messages without offering cancellation on unsupported servers", () => {
    const html = renderToStaticMarkup(
      createElement(WaitingRuns, { runs, messages: [], onCancel: undefined, disabled: false }),
    );
    expect(html).toContain("Queued 2");
    expect(html).not.toContain("<button");
  });
});
