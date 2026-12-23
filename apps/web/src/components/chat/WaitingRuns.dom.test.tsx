// @vitest-environment happy-dom
import { MessageId, RunId } from "@notcodex/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { WaitingRuns } from "./WaitingRuns";

it("moves by stable run IDs without cancelling or submitting the form", () => {
  const runs = ["a", "b", "c"].map((id) => ({
    runId: RunId.make(id),
    messageId: MessageId.make("m-" + id),
  }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const onMove = vi.fn(),
    onCancel = vi.fn(),
    onSubmit = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() =>
      root.render(
        <form onSubmit={onSubmit}>
          <WaitingRuns
            runs={runs}
            messages={[]}
            onMove={onMove}
            onCancel={onCancel}
            disabled={false}
          />
        </form>,
      ),
    );
    const click = (label: string) =>
      act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
    click("Move queued message 1 up");
    click("Move queued message 3 down");
    expect(onMove).not.toHaveBeenCalled();
    click("Move queued message 2 up");
    click("Move queued message 1 down");
    click("Move queued message 2 down");
    expect(onMove.mock.calls).toEqual([
      ["b", "a"],
      ["a", "c"],
      ["b", null],
    ]);
    expect(onCancel).not.toHaveBeenCalled();
    click("Cancel queued message 2");
    expect(onCancel.mock.calls).toEqual([["b"]]);
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
