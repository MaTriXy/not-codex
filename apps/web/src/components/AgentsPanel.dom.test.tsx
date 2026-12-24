// @vitest-environment happy-dom
import { EnvironmentId, EventId, ThreadId } from "@notcodex/contracts";
import {
  foldSubagentActivities,
  deriveAgentPanelModel,
} from "@notcodex/client-runtime/state/subagentRuntime";
import { Atom } from "effect/unstable/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { AgentsPanel } from "./AgentsPanel";

const { stop, notify } = vi.hoisted(() => ({ stop: vi.fn(), notify: vi.fn() }));
vi.mock("~/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const linkedTaskOutput = vi.hoisted(() => vi.fn());
vi.mock("~/state/orchestration", () => ({
  orchestrationEnvironment: { stopSubagent: {}, linkedTaskOutput },
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => stop }));
vi.mock("./ui/toast", () => ({ toastManager: { add: notify } }));

it("stops only a supported launch and waits for provider activity before removing the control", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const threadId = ThreadId.make("thread");
  const environmentId = EnvironmentId.make("local");
  const render = (finished: boolean) => {
    const rows = ["child", "peer", "legacy", "workflow"].map((taskId) => ({
      id: EventId.make(taskId),
      kind: "task.started",
      tone: "info" as const,
      summary: "Started",
      turnId: null,
      createdAt: new Date().toISOString(),
      payload: {
        taskId,
        title: taskId,
        agentKind: "agent",
        taskType: taskId === "workflow" ? "local_workflow" : "local_agent",
        ...(taskId === "legacy" ? {} : { stopLaunchId: "launch-" + taskId }),
      },
    }));
    const agents = foldSubagentActivities(
      finished
        ? [
            ...rows,
            {
              ...rows[0]!,
              kind: "task.completed",
              payload: { ...rows[0]!.payload, status: "stopped" },
            },
          ]
        : rows,
    );
    root.render(
      <AgentsPanel
        model={deriveAgentPanelModel({ agents })}
        threadId={threadId}
        environmentId={environmentId}
      />,
    );
  };
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>('[aria-label="Stop ' + name + '"]');
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    let finish!: (value: unknown) => void;
    stop.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => render(false));
    expect(button("legacy")).toBeNull();
    expect(button("workflow")).toBeTruthy();
    await act(async () => button("child")!.click());
    expect(button("child")!.disabled).toBe(true);
    expect(button("peer")!.disabled).toBe(false);
    expect(stop).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId, taskId: "child", launchId: "launch-child" },
    });
    await act(async () => finish({ _tag: "Success", value: "unconfirmed" }));
    expect(notify).toHaveBeenCalledOnce();
    expect(button("child")!.disabled).toBe(false);
    stop.mockResolvedValueOnce({ _tag: "Success", value: "cancelled" });
    await act(async () => button("child")!.click());
    expect(button("child")).toBeTruthy();
    await act(async () => render(true));
    expect(button("child")).toBeNull();
    expect(button("peer")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("previews a linked reply through the parent and opens the full task with a direct connection", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const threadId = ThreadId.make("parent");
  const childThreadId = ThreadId.make("child");
  const environmentId = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const taskId = "remote-" + "b".repeat(64);
  const open = vi.fn();
  const agents = foldSubagentActivities([
    {
      id: EventId.make("start"),
      kind: "task.started",
      tone: "info",
      summary: "Started",
      turnId: null,
      createdAt: new Date().toISOString(),
      payload: { taskId, title: "Build", agentKind: "agent", taskType: "local_agent" },
    },
  ]).map((agent) => ({
    ...agent,
    delegatedEnvironmentId: remote,
    delegatedEnvironmentLabel: "Receiver",
    delegatedThreadId: childThreadId,
  }));
  const render = (connected: boolean) =>
    root.render(
      <AgentsPanel
        model={deriveAgentPanelModel({ agents })}
        threadId={threadId}
        environmentId={environmentId}
        previewLinkedTask={(id) => !connected && id === remote}
        onOpenTask={open}
      />,
    );
  const reply = Atom.make({
    _tag: "Success",
    value: {
      kind: "snapshot",
      status: "running",
      text: "Build output",
      truncated: true,
      historyEnabled: true,
    },
  });
  const history = (text: string, beforeCursor: string | null) =>
    Atom.make({
      _tag: "Success",
      value: {
        kind: "history",
        hash: "page",
        older: beforeCursor ? { beforeCursor } : null,
        items: [{ role: "user", id: "one", text, streaming: false, continued: false }],
      },
    });
  const latest = history("Current request", "before");
  const older = history("Older request", null);
  linkedTaskOutput.mockImplementation(({ input }) =>
    input.history ? (input.history.beforeCursor ? older : latest) : reply,
  );
  const click = (label: string) =>
    act(async () => host.querySelector<HTMLButtonElement>('[aria-label="' + label + '"]')!.click());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => render(false));
    await click("Open task Build on Receiver");
    expect(open).not.toHaveBeenCalled();
    expect(linkedTaskOutput).toHaveBeenCalledWith({
      environmentId,
      input: { threadId, taskId, environmentId: remote, childThreadId },
    });
    expect(host.textContent).toContain("Build output");
    expect(host.textContent).toContain("16,000");
    const navigate = (label: string) =>
      act(async () =>
        Array.from(host.querySelectorAll("button"))
          .find((button) => button.textContent === label)!
          .click(),
      );
    await navigate("Thread history");
    expect(host.textContent).toContain("Current request");
    expect(host.textContent).not.toContain("Build output");
    await navigate("Older");
    expect(host.textContent).toContain("Older request");
    expect(host.textContent).not.toContain("Current request");
    await navigate("Newer");
    expect(host.textContent).toContain("Current request");
    await navigate("Task reply");
    expect(host.textContent).toContain("Build output");
    await click("Back to agents");
    expect(host.textContent).not.toContain("Build output");
    await act(async () => render(true));
    await click("Open task Build on Receiver");
    expect(open).toHaveBeenCalledExactlyOnceWith(childThreadId, remote);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
