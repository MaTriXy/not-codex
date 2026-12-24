import { EventId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as ThreadBackgroundLiveness from "./ThreadBackgroundLiveness.ts";

describe("ThreadBackgroundLiveness", () => {
  it("uses the latest user mark across background jobs and restores the previous request", () => {
    const service = ThreadBackgroundLiveness.make();
    const job = {
      threadId: "t",
      taskType: "local_bash",
      status: undefined,
      createdAt: "2026-01-01T00:00:00Z",
    };
    for (const taskId of ["b", "a"]) {
      service.recordTaskLiveness({
        ...job,
        kind: "started",
        taskId,
        activityId: EventId.make(taskId),
      });
      service.recordTaskLiveness({
        ...job,
        kind: "updated",
        taskId,
        wait: "input",
        activityId: EventId.make("mark-" + taskId),
      });
    }
    expect(service.getInputRequest("t")?.id).toBe("mark-b");
    service.recordTaskLiveness({
      ...job,
      kind: "updated",
      taskId: "a",
      activityId: EventId.make("new"),
      markedAt: "2026-01-01T00:01:00Z",
      wait: "input",
    });
    expect(service.getInputRequest("t")?.id).toBe("new");
    service.recordTaskLiveness({ ...job, kind: "updated", taskId: "a", wait: null });
    expect(service.getInputRequest("t")?.id).toBe("mark-b");
    service.recordTaskLiveness({ ...job, kind: "completed", taskId: "b" });
    expect(service.getInputRequest("t")).toBeNull();
  });
  it("distinguishes monitor wakes from unmarked background shells", () => {
    const service = ThreadBackgroundLiveness.make();
    const input = { threadId: "t", taskId: "one", taskType: "local_bash", status: undefined };
    service.recordTaskLiveness({ ...input, kind: "started" });
    expect(service.hasMonitor("t")).toBe(false);
    service.recordTaskLiveness({
      ...input,
      taskType: "monitor_mcp",
      kind: "updated",
      status: "running",
    });
    expect(service.hasMonitor("t")).toBe(true);
    service.recordTaskLiveness({ ...input, kind: "updated", status: "running" });
    expect(service.hasMonitor("t")).toBe(false);
    service.recordTaskLiveness({ ...input, taskType: "monitor", kind: "started" });
    service.clearThreadLiveness("t");
    expect(service.hasMonitor("t")).toBe(false);
  });
  it("keeps background command details through progress and removes them on idle", () => {
    const service = ThreadBackgroundLiveness.make();
    const shell = { threadId: "t", taskId: "s", taskType: "local_bash", status: undefined };
    const startedAt = "2026-12-23T00:00:00.000Z";
    service.recordTaskLiveness({
      ...shell,
      kind: "started",
      createdAt: startedAt,
      activityId: EventId.make("started"),
    });
    service.recordTaskLiveness({
      ...shell,
      kind: "progress",
      createdAt: "2026-12-23T00:01:00.000Z",
    });
    service.recordTaskLiveness({
      ...shell,
      taskId: "nested",
      agentId: "owner",
      kind: "started",
      createdAt: startedAt,
    });
    expect(service.getBackgroundTasks("t")).toEqual([
      { taskId: "s", taskType: "local_bash", startedAt, activityId: "started" },
    ]);
    service.recordTaskLiveness({ ...shell, kind: "updated", status: "idle" });
    expect(service.getBackgroundTasks("t")).toBeNull();
    expect(service.getThreadBackgroundLiveness("t")).toBeNull();
  });

  it("holds only awaited commands through progress and clears input on release", () => {
    const state = ThreadBackgroundLiveness.make();
    const task = { threadId: "t", taskId: "s", taskType: "local_bash", status: undefined };
    const record = state.recordTaskLiveness;
    record({
      ...task,
      kind: "started",
      activityId: EventId.make("start"),
      createdAt: "2026-12-23T00:00:00Z",
    });
    expect(state.getThreadBackgroundLiveness("t")).toBe("monitoring");
    record({ ...task, kind: "updated", wait: "input" });
    record({ ...task, kind: "progress" });
    expect(state.getThreadBackgroundLiveness("t")).toBe("working");
    expect(state.getBackgroundTasks("t")?.[0]?.wait).toBe("input");
    record({ ...task, kind: "updated", wait: null });
    expect(state.getThreadBackgroundLiveness("t")).toBe("monitoring");
    expect(state.getBackgroundTasks("t")?.[0]?.wait).toBeUndefined();
    record({ ...task, kind: "updated", wait: "working" });
    expect(state.getThreadBackgroundLiveness("t")).toBe("working");
    record({ ...task, kind: "completed" });
    record({ ...task, kind: "updated", wait: "input" });
    expect(state.getBackgroundTasks("t")).toBeNull();
    expect(state.getThreadBackgroundLiveness("t")).toBeNull();
  });

  it("keeps an MCP job working until completion and leaves child work under its owner", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const task = { threadId: "thread", taskId: "export", taskType: "mcp_task", status: undefined };
    liveness.recordTaskLiveness({ ...task, kind: "started" });
    expect(liveness.getThreadBackgroundLiveness("thread")).toBe("working");
    liveness.recordTaskLiveness({ ...task, kind: "completed" });
    expect(liveness.getThreadBackgroundLiveness("thread")).toBeNull();
    liveness.recordTaskLiveness({ ...task, kind: "started", agentId: "owner" });
    expect(liveness.getThreadBackgroundLiveness("thread")).toBeNull();
  });

  it("does not let status-free progress or metadata restart an idle task", () => {
    const liveness = ThreadBackgroundLiveness.make();
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "task",
      taskType: undefined,
      status: undefined,
      kind: "started",
    });
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "task",
      taskType: undefined,
      status: "idle",
      kind: "updated",
    });
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "task",
      taskType: undefined,
      status: undefined,
      kind: "progress",
    });
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "task",
      taskType: undefined,
      status: undefined,
      kind: "updated",
    });
    expect(liveness.getThreadBackgroundLiveness("thread")).toBeNull();

    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "completed-task",
      taskType: undefined,
      status: undefined,
      kind: "started",
    });
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "completed-task",
      taskType: undefined,
      status: "completed",
      kind: "completed",
    });
    liveness.recordTaskLiveness({
      threadId: "thread",
      taskId: "completed-task",
      taskType: undefined,
      status: undefined,
      kind: "updated",
    });
    expect(liveness.getThreadBackgroundLiveness("thread")).toBeNull();
  });

  it("agents present as working; monitors as monitoring; agents win", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const threadId = "t-live-1";
    liveness.recordTaskLiveness({
      threadId,
      taskId: "m1",
      taskType: "local_bash",
      status: undefined,
      kind: "started",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("monitoring");
    liveness.recordTaskLiveness({
      threadId,
      taskId: "a1",
      taskType: "subagent",
      status: undefined,
      kind: "started",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("working");
    liveness.recordTaskLiveness({
      threadId,
      taskId: "a1",
      taskType: "subagent",
      status: "completed",
      kind: "completed",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("monitoring");
    liveness.recordTaskLiveness({
      threadId,
      taskId: "m1",
      taskType: "local_bash",
      status: "completed",
      kind: "completed",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
  });

  it("terminal rows without a taskType still clear monitor entries", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const threadId = "t-live-2";
    liveness.recordTaskLiveness({
      threadId,
      taskId: "m1",
      taskType: "local_bash",
      status: undefined,
      kind: "started",
    });
    // Terminal tick arrives with no taskType (common on task.completed).
    liveness.recordTaskLiveness({
      threadId,
      taskId: "m1",
      taskType: undefined,
      status: "completed",
      kind: "completed",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
  });

  it("nested agents (agentId + agent taskType) still count toward liveness", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const threadId = "t-live-nested";
    liveness.recordTaskLiveness({
      threadId,
      taskId: "n1",
      taskType: "local_agent",
      status: undefined,
      kind: "started",
      agentId: "owner",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("working");
    liveness.recordTaskLiveness({
      threadId,
      taskId: "n1",
      taskType: "local_agent",
      status: "completed",
      kind: "completed",
      agentId: "owner",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
  });

  it("untyped rows count as agents; idle is not live; agent-owned tasks are ignored", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const threadId = "t-live-3";
    liveness.recordTaskLiveness({
      threadId,
      taskId: "wf:1",
      taskType: undefined,
      status: "running",
      kind: "progress",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("working");
    liveness.recordTaskLiveness({
      threadId,
      taskId: "wf:1",
      taskType: undefined,
      status: "idle",
      kind: "updated",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
    liveness.recordTaskLiveness({
      threadId,
      taskId: "sh:1",
      taskType: "local_bash",
      status: undefined,
      kind: "started",
      agentId: "owner",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
  });

  it("reclassification moves a task between buckets instead of duplicating it", () => {
    const liveness = ThreadBackgroundLiveness.make();
    const threadId = "t-live-reclass";
    // First seen without a taskType: counts as an agent.
    liveness.recordTaskLiveness({
      threadId,
      taskId: "x1",
      taskType: undefined,
      status: "running",
      kind: "started",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("working");
    // Later transition reveals it's a shell: downgrade to monitoring, not
    // a stale duplicate pinning "working".
    liveness.recordTaskLiveness({
      threadId,
      taskId: "x1",
      taskType: "local_bash",
      status: "running",
      kind: "progress",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBe("monitoring");
    // Turning out to be inert or agent-owned drops the prior entry too.
    liveness.recordTaskLiveness({
      threadId,
      taskId: "x1",
      taskType: "local_bash",
      status: "running",
      kind: "progress",
      agentId: "owner",
    });
    expect(liveness.getThreadBackgroundLiveness(threadId)).toBeNull();
  });

  it("plan tasks are inert; clear removes everything; instances are isolated", () => {
    const a = ThreadBackgroundLiveness.make();
    const b = ThreadBackgroundLiveness.make();
    a.recordTaskLiveness({
      threadId: "t",
      taskId: "p1",
      taskType: "plan",
      status: undefined,
      kind: "started",
    });
    expect(a.getThreadBackgroundLiveness("t")).toBeNull();
    a.recordTaskLiveness({
      threadId: "t",
      taskId: "a1",
      taskType: "local_workflow",
      status: undefined,
      kind: "started",
    });
    expect(a.getThreadBackgroundLiveness("t")).toBe("working");
    expect(b.getThreadBackgroundLiveness("t")).toBeNull();
    a.clearThreadLiveness("t");
    expect(a.getThreadBackgroundLiveness("t")).toBeNull();
  });
});
