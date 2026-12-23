// @vitest-environment happy-dom
import { EventId, type BackgroundTaskRef } from "@notcodex/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { BackgroundTasks } from "./BackgroundTasks";

it("shows only commands owned by the listed task and removes completed work while open", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const startedAt = new Date(Date.now() - 130_000).toISOString();
  const shell = {
    taskId: "build",
    wait: "input",
    taskType: "local_bash",
    activityId: EventId.make("a"),
    startedAt,
  } as const;
  const mcp = {
    taskId: "report",
    wait: "working",
    taskType: "mcp_task",
    activityId: EventId.make("b"),
    startedAt,
  } as const;
  const render = (tasks: readonly BackgroundTaskRef[]) =>
    root.render(
      <BackgroundTasks
        tasks={tasks}
        activities={[shell, mcp].map((task) => ({
          id: task.activityId,
          kind: "task.started",
          tone: "info",
          summary: "Started",
          createdAt: startedAt,
          turnId: null,
          payload:
            task === shell
              ? { taskId: "build", title: "Build project", backgroundCommand: "vp run build" }
              : { taskId: "wrong", title: "Wrong task", backgroundCommand: "unrelated" },
        }))}
      />,
    );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => render([shell, mcp]));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Show background work"]')!.click(),
    );
    const list = document.querySelector('[aria-label="Background work"]');
    expect(list?.querySelectorAll("li")).toHaveLength(2);
    expect(list?.textContent).toContain("Build project");
    expect(list?.textContent).toContain("Needs your input");
    expect(list?.querySelector("code")?.textContent).toBe("vp run build");
    expect(list?.querySelector("time")?.textContent).toBe("2m");
    expect(list?.textContent).not.toContain("unrelated");
    await act(async () => render([mcp]));
    expect(list?.querySelectorAll("li")).toHaveLength(1);
    expect(list?.textContent).toContain("MCP task");
    expect(list?.textContent).toContain("Waiting for completion");
    expect(list?.textContent).not.toContain("Needs your input");
    expect(list?.querySelector("code")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
