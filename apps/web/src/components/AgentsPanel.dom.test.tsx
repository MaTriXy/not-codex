// @vitest-environment happy-dom
import { EnvironmentId, EventId, ThreadId } from "@notcodex/contracts";
import {
  foldSubagentActivities,
  deriveAgentPanelModel,
} from "@notcodex/client-runtime/state/subagentRuntime";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { AgentsPanel } from "./AgentsPanel";

const { stop, notify } = vi.hoisted(() => ({ stop: vi.fn(), notify: vi.fn() }));
vi.mock("~/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("~/state/orchestration", () => ({ orchestrationEnvironment: { stopSubagent: {} } }));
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
