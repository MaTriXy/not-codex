import { viewUsageLimits } from "@notcodex/client-runtime/state/usageLimits";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderUsageLimits,
} from "@notcodex/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { UsageLimitsPopover } from "./UsageLimitsMeter";

vi.mock("../ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverPopup: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ render }: { render: ReactNode }) => render,
}));
vi.mock("~/state/server", () => ({ serverEnvironment: {} }));

const NOW = Date.parse("2027-01-01T06:00:00.000Z");

function render(sessionPercent: number, nowMs = NOW) {
  const usage: ProviderUsageLimits = {
    instanceId: ProviderInstanceId.make("codex_work"),
    driver: ProviderDriverKind.make("codex"),
    windows: [
      {
        id: "session",
        kind: "session",
        label: "5-hour limit",
        usedPercent: sessionPercent,
        resetsAt: "2027-01-01T08:00:00.000Z",
        observedAt: "2027-01-01T05:59:00.000Z",
      },
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly limit",
        usedPercent: 13,
        resetsAt: "2027-01-05T06:00:00.000Z",
        observedAt: "2027-01-01T05:59:00.000Z",
      },
    ],
  };
  return renderToStaticMarkup(
    <UsageLimitsPopover
      usage={usage}
      view={viewUsageLimits(usage, nowMs)!}
      nowMs={nowMs}
      instanceName="Codex Work"
      timestampFormat="24-hour"
    />,
  );
}

describe("UsageLimitsPopover", () => {
  it("shows both limits, their reset times and the account", () => {
    const markup = render(42);
    expect(markup).toContain('aria-label="Usage limits. 5-hour limit: 42% used');
    expect(markup).toContain("Resets in 2h (");
    expect(markup).toContain("Resets in 4d (");
    expect(markup).toContain("Codex Work");
    expect(markup).toContain('aria-valuenow="13"');
    expect(markup).not.toContain("Near the limit");
  });

  it("warns in words as well as color", () => {
    const markup = render(96);
    expect(markup).toContain("text-destructive");
    expect(markup).toContain("lucide-triangle-alert");
    expect(markup).toContain(">Near the limit<");
  });

  it("does not show an old percentage after the reset", () => {
    const markup = render(96, Date.parse("2027-01-01T08:00:00.000Z"));
    expect(markup).not.toContain("96%");
    expect(markup).toContain("New usage shows after the next reply");
    expect(markup).toContain("lucide-gauge");
  });
});
