// @vitest-environment happy-dom
import { MessageId, ProviderInstanceId, RunId } from "@notcodex/contracts";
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

it("keeps an edit on failure and saves against the same run without submitting the composer", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const selected = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" };
  const onEdit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const onSubmit = vi.fn();
  const id = MessageId.make("message");
  const runs = [{ runId: RunId.make("run"), messageId: id }];
  const messages = [
    {
      id,
      role: "user" as const,
      text: "  original  ",
      streaming: false,
      turnId: null,
      createdAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:00Z",
    },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    act(() =>
      root.render(
        <form onSubmit={onSubmit}>
          <WaitingRuns
            runs={runs}
            messages={messages}
            onEdit={onEdit}
            editModel={selected}
            onCancel={undefined}
            disabled={false}
          />
        </form>,
      ),
    );
    const click = async (label: string) =>
      await act(async () =>
        host.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!.click(),
      );
    await click("Edit queued message 1");
    const field = host.querySelector("textarea")!;
    expect(field.value).toBe("  original  ");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        "revised",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save queued edit");
    expect(host.querySelector("textarea")?.value).toBe("revised");
    await click("Use gpt-5.1-codex for this queued message");
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
    await click("Save queued edit");
    expect(onEdit.mock.calls).toEqual([
      [{ runId: "run", text: "revised" }],
      [{ runId: "run", text: "revised", modelSelection: selected }],
    ]);
    expect(host.querySelector("textarea")).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("can replace a queued file without sending the composer or dropping edits on a capability change", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onEdit = vi.fn().mockResolvedValue(true);
  const id = MessageId.make("message");
  const file = {
    type: "image" as const,
    id: "thread_old",
    name: "old.png",
    mimeType: "image/png",
    sizeBytes: 2,
  };
  const upload = { ...file, id: "pending_new", name: "new.png" };
  const render = (enabled: boolean) =>
    act(() =>
      root.render(
        <WaitingRuns
          runs={[{ runId: RunId.make("run"), messageId: id }]}
          messages={[
            {
              id,
              role: "user",
              text: "",
              attachments: [file],
              streaming: false,
              turnId: null,
              createdAt: "2026-12-23T00:00:00Z",
              updatedAt: "2026-12-23T00:00:00Z",
            },
          ]}
          onEdit={onEdit}
          onCancel={undefined}
          disabled={false}
          editAttachments={enabled ? [upload] : undefined}
        />,
      ),
    );
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]');
  const click = async (name: string) => await act(async () => button(name)!.click());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    render(false);
    await click("Edit queued message 1");
    expect(button("Remove old.png")).toBeNull();
    render(true);
    await click("Remove old.png");
    expect(button("Save queued edit")?.disabled).toBe(true);
    await click("Add new.png from composer");
    expect(button("Add new.png from composer")).toBeNull();
    render(false);
    expect(button("Save queued edit")?.disabled).toBe(true);
    render(true);
    await click("Save queued edit");
    expect(onEdit.mock.calls).toEqual([[{ runId: "run", text: "", attachments: [upload] }]]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers explicit hold or resume controls without submitting another prompt", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const runId = RunId.make("selected");
  const runs = [{ runId, messageId: MessageId.make("message"), queueHeld: true }];
  const onSubmit = vi.fn(),
    resume = vi.fn(),
    start = vi.fn(),
    hold = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    const render = (
      controls: React.ComponentProps<typeof WaitingRuns>["controls"],
      disabled = false,
    ) =>
      act(() =>
        root.render(
          <form onSubmit={onSubmit}>
            <WaitingRuns
              runs={runs}
              controls={controls}
              messages={[]}
              onCancel={undefined}
              disabled={disabled}
            />
          </form>,
        ),
      );
    const button = (label: string) =>
      host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    render(undefined);
    expect(button("Resume queue")).toBeNull();
    render({ kind: "hold", hold });
    act(() => button("Stop and hold")!.click());
    expect(hold).toHaveBeenCalledOnce();
    render({ kind: "resume", resume, start }, true);
    expect(button("Resume queue")?.disabled).toBe(true);
    render({ kind: "resume", resume, start });
    act(() => button("Send queued message 1 first")!.click());
    expect(start).toHaveBeenCalledWith(runId);
    expect(resume).not.toHaveBeenCalled();
    act(() => button("Resume queue")!.click());
    expect(resume).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("says when a queued message that cannot be steered will be sent", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const texts = ["use $review", "also check the tests"];
  const render = (queueHeld: boolean) =>
    act(() =>
      root.render(
        <WaitingRuns
          runs={texts.map((_, i) => ({
            runId: RunId.make("run-" + i),
            messageId: MessageId.make("m-" + i),
            queueHeld,
          }))}
          messages={texts.map((text, i) => ({
            id: MessageId.make("m-" + i),
            role: "user" as const,
            text,
            streaming: false,
            turnId: null,
            createdAt: "2026-12-23T00:00:00Z",
            updatedAt: "2026-12-23T00:00:00Z",
          }))}
          controls={{ kind: "hold", hold: vi.fn(), steer: vi.fn(), steerProvider: "codex" }}
          onCancel={undefined}
          disabled={false}
        />,
      ),
    );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    render(false);
    expect(host.textContent?.match(/Sends when this turn ends/g)).toHaveLength(1);
    expect(host.querySelector('[aria-label="Steer with queued message 1"]')).toBeNull();
    expect(host.querySelector('[aria-label="Steer with queued message 2"]')).not.toBeNull();
    render(true);
    expect(host.textContent).not.toContain("Sends when");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
