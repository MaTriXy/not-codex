import { EventId, TurnId } from "@notcodex/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { deriveLatestContextWindowSnapshot } from "@notcodex/client-runtime/state/contextWindow";
import { ContextWindowMeter } from "./ContextWindowMeter";

vi.mock("../ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverPopup: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ closeDelay, render }: { closeDelay: number; render: ReactNode }) => (
    <div data-close-delay={closeDelay}>{render}</div>
  ),
}));

function makeUsage(payload: Record<string, unknown>) {
  const snapshot = deriveLatestContextWindowSnapshot([
    {
      id: EventId.make("activity-1"),
      tone: "info",
      kind: "context-window.updated",
      summary: "Context updated",
      payload,
      turnId: TurnId.make("turn-1"),
      createdAt: "2026-08-24T12:00:00.000Z",
    },
  ]);
  if (!snapshot) {
    throw new Error("The context window test fixture did not produce a snapshot.");
  }
  return snapshot;
}

const usage = makeUsage({ usedTokens: 100_000, maxTokens: 1_000_000 });

describe("ContextWindowMeter", () => {
  it("keeps the hover popover open while the pointer moves to the compact button", () => {
    const markup = renderToStaticMarkup(<ContextWindowMeter usage={usage} onCompact={() => {}} />);

    expect(markup).toContain('data-close-delay="150"');
    expect(markup).toContain("Compact context");
  });

  it("closes an informational hover popover without delay", () => {
    const markup = renderToStaticMarkup(<ContextWindowMeter usage={usage} />);

    expect(markup).toContain('data-close-delay="0"');
    expect(markup).not.toContain("Compact context");
  });

  it("explains why the compact action is disabled", () => {
    const markup = renderToStaticMarkup(
      <ContextWindowMeter
        usage={usage}
        onCompact={() => {}}
        compactDisabled
        compactDisabledReason="Send or clear your draft before compacting"
      />,
    );

    expect(markup).toContain('disabled=""');
    expect(markup).toContain("Send or clear your draft before compacting");
  });

  it("measures against the compaction point and still states the model limit", () => {
    const markup = renderToStaticMarkup(
      <ContextWindowMeter
        usage={makeUsage({
          usedTokens: 312_000,
          maxTokens: 1_000_000,
          compactsAutomatically: true,
          autoCompactThreshold: 367_000,
        })}
      />,
    );

    expect(markup).toContain("Context 85% of the automatic compaction limit used");
    expect(markup).toContain("312k/367k");
    expect(markup).toMatch(/Model limit<\/span><span[^>]*>1m</);
    expect(markup).toContain('stroke="var(--warning)"');
  });

  it("omits the model limit row when nothing compacts earlier", () => {
    const markup = renderToStaticMarkup(<ContextWindowMeter usage={usage} />);

    expect(markup).toContain("Context window 10% used");
    expect(markup).toContain("100k/1m");
    expect(markup).not.toContain("Model limit");
    expect(markup).toContain('stroke="var(--info)"');
  });
});
