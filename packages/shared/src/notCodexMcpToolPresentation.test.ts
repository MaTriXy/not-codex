import { describe, expect, it } from "vite-plus/test";

import {
  NOT_CODEX_CORE_MCP_TOOL_NAMES,
  resolveNotCodexMcpSummaryAction,
  resolveNotCodexMcpToolPresentation,
} from "./notCodexMcpToolPresentation.ts";

describe("resolveNotCodexMcpToolPresentation", () => {
  it("recognizes every Not Codex tool across provider prefixes and completion suffixes", () => {
    for (const tool of NOT_CODEX_CORE_MCP_TOOL_NAMES) {
      const presentation = resolveNotCodexMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__not-codex__",
        "mcp__not_codex__",
        "mcp__notcodex__",
        "Not-codex.",
        "notcodex.",
        "not-codex-direct.",
        "mcp__not_codex_direct__",
        "not_codex/",
        "notcodex:",
        "mcp_not-codex_",
        "Not Codex ",
        "not-codex · ",
      ]) {
        expect(resolveNotCodexMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveNotCodexMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveNotCodexMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(
      resolveNotCodexMcpSummaryAction("mcp__not-codex__notcodex_queue", { action: "list" }),
    ).toBe("queue-list");
    expect(resolveNotCodexMcpSummaryAction("notcodex_queue", { action: "edit" })).toBe(
      "queue-edit",
    );
    expect(resolveNotCodexMcpSummaryAction("notcodex_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveNotCodexMcpSummaryAction("notcodex_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(
      resolveNotCodexMcpSummaryAction("notcodex_thread_configure", {
        toolName: "notcodex_thread_configure",
        args: { modelSelection: { provider: "codex", model: "gpt-5" } },
      }),
    ).toBe("thread-configure");
    expect(resolveNotCodexMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveNotCodexMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
