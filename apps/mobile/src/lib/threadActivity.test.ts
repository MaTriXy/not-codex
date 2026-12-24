import { describe, expect, it } from "vite-plus/test";

import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationThread,
  type OrchestrationThreadActivity,
} from "@notcodex/contracts";

import {
  derivePendingUserInputs,
  buildPendingUserInputAnswers,
  buildThreadFeed,
  deriveThreadFeedPresentation,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type ThreadFeedActivity,
  type ThreadFeedEntry,
} from "./threadActivity";

const singleSelectQuestion = {
  id: "runtime",
  header: "Runtime",
  question: "Which runtime should be used?",
  options: [
    { label: "Go", description: "One binary" },
    { label: "Node.js", description: "Reuse TypeScript" },
  ],
  multiSelect: false,
} as const;

const multiSelectQuestion = {
  id: "scope",
  header: "Scope",
  question: "Which data should be collected?",
  options: [
    { label: "Orders", description: "Receipts" },
    { label: "Listings", description: "Inventory" },
  ],
  multiSelect: true,
} as const;

describe("pending user input answers", () => {
  it("replaces single-select options and toggles multi-select options", () => {
    expect(
      togglePendingUserInputOptionSelection(
        singleSelectQuestion,
        { selectedOptionLabels: ["Go"] },
        "Node.js",
      ),
    ).toEqual({ customAnswer: "", selectedOptionLabels: ["Node.js"] });

    const orders = togglePendingUserInputOptionSelection(multiSelectQuestion, undefined, "Orders");
    const ordersAndListings = togglePendingUserInputOptionSelection(
      multiSelectQuestion,
      orders,
      "Listings",
    );
    expect(ordersAndListings).toEqual({
      customAnswer: "",
      selectedOptionLabels: ["Orders", "Listings"],
    });
    expect(
      togglePendingUserInputOptionSelection(multiSelectQuestion, ordersAndListings, "Orders"),
    ).toEqual({ customAnswer: "", selectedOptionLabels: ["Listings"] });

    const paddedOrders = togglePendingUserInputOptionSelection(
      multiSelectQuestion,
      undefined,
      "  Orders  ",
    );
    expect(paddedOrders).toEqual({ customAnswer: "", selectedOptionLabels: ["Orders"] });
    expect(
      togglePendingUserInputOptionSelection(multiSelectQuestion, paddedOrders, "  Orders  "),
    ).toEqual({ customAnswer: "" });
  });

  it("builds array answers for multi-select questions", () => {
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, multiSelectQuestion], {
        runtime: { selectedOptionLabels: ["Go"] },
        scope: { selectedOptionLabels: ["Orders", "Listings"] },
      }),
    ).toEqual({
      runtime: "Go",
      scope: ["Orders", "Listings"],
    });
  });

  it("clears selected options while a custom answer is active", () => {
    expect(
      setPendingUserInputCustomAnswer(
        { selectedOptionLabels: ["Orders", "Listings"] },
        "Orders first",
      ),
    ).toEqual({ customAnswer: "Orders first" });
  });

  it("matches selected chips against normalized option labels", () => {
    expect(
      isPendingUserInputOptionSelected({ selectedOptionLabels: ["Orders"] }, "  Orders  "),
    ).toBe(true);
    expect(
      isPendingUserInputOptionSelected(
        { selectedOptionLabels: ["Orders"], customAnswer: "Orders first" },
        "  Orders  ",
      ),
    ).toBe(false);
  });
});

function makeActivity(
  input: Partial<OrchestrationThreadActivity> &
    Pick<OrchestrationThreadActivity, "id" | "kind" | "summary" | "createdAt">,
): OrchestrationThreadActivity {
  return {
    tone: "info",
    payload: {},
    turnId: null,
    ...input,
  };
}

it("requires a typed answer for a question without choices", () => {
  const questions = [{ ...singleSelectQuestion, options: [] }];
  const [request] = derivePendingUserInputs([
    makeActivity({
      id: EventId.make("text-input"),
      createdAt: "2026-04-01T00:00:00Z",
      kind: "user-input.requested",
      summary: "Input",
      payload: { requestId: "input-1", questions },
    }),
  ]);
  expect(request?.questions).toEqual(questions);
  expect(buildPendingUserInputAnswers(request!.questions, {})).toBeNull();
  expect(
    buildPendingUserInputAnswers(request!.questions, { runtime: { customAnswer: "  Bun  " } }),
  ).toEqual({ runtime: "Bun" });
});

function makeThread(
  input: Partial<OrchestrationThread> & Pick<OrchestrationThread, "id" | "projectId" | "title">,
): OrchestrationThread {
  return {
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    messages: [],
    proposedPlans: [],
    activities: [],
    checkpoints: [],
    session: null,
    ...input,
    settledOverride: input.settledOverride ?? null,
    settledAt: input.settledAt ?? null,
  };
}

describe("buildThreadFeed", () => {
  it("keeps long Claude commands expandable without repeating them in full detail", () => {
    const command = `printf 'first line\nsecond line'\n&& printf done`;
    const thread = makeThread({
      id: ThreadId.make("thread-long-command"),
      projectId: ProjectId.make("project-1"),
      title: "Long command",
      activities: [
        makeActivity({
          id: EventId.make("long-command"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Command run",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Command run",
            detail: `Bash: ${command}`,
            data: { toolName: "Bash", command },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row).toMatchObject({ detail: command, hasCommand: true });
    expect(row?.fullDetail).toBe(command);
    expect(row?.copyText).toBe(`Command run\n${command}`);
  });

  it("keeps command output when it equals the displayed command", () => {
    const command = "printf hello";
    const thread = makeThread({
      id: ThreadId.make("thread-matching-command-output"),
      projectId: ProjectId.make("project-1"),
      title: "Matching output",
      activities: [
        makeActivity({
          id: EventId.make("matching-command-output"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Command run",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Command run",
            detail: `Bash: ${command}`,
            data: { toolName: "Bash", command, rawOutput: { content: command } },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row?.detail).toBe(command);
    expect(row?.fullDetail).toBe(`${command}\n\n${command}`);
    expect(row?.copyText).toBe(`Command run\n${command}\n\n${command}`);
  });

  it("keeps OpenCode detail-only output when it equals the command", () => {
    const command = "printf hello";
    const thread = makeThread({
      id: ThreadId.make("thread-opencode-detail-output"),
      projectId: ProjectId.make("project-1"),
      title: "OpenCode detail output",
      activities: [
        makeActivity({
          id: EventId.make("opencode-detail-output"),
          kind: "tool.completed",
          tone: "tool",
          summary: "bash",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "bash",
            detail: command,
            data: { command },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row?.fullDetail).toBe(`${command}\n\n${command}`);
  });

  it("drops a truncated Claude echo of a long command", () => {
    const command = `git add -A && git commit -m "${"x".repeat(200)}"`;
    const thread = makeThread({
      id: ThreadId.make("thread-truncated-echo"),
      projectId: ProjectId.make("project-1"),
      title: "Truncated echo",
      activities: [
        makeActivity({
          id: EventId.make("truncated-echo"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Command run",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Command run",
            detail: `Bash: ${command}`.slice(0, 177) + "...",
            data: { toolName: "Bash", command },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row?.fullDetail).toBe(command);
  });

  it("drops an ACP command echo when the update omits the tool kind", () => {
    const command = "pnpm test";
    const thread = makeThread({
      id: ThreadId.make("thread-acp-no-kind"),
      projectId: ProjectId.make("project-1"),
      title: "ACP no kind",
      activities: [
        makeActivity({
          id: EventId.make("acp-no-kind"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Terminal",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Terminal",
            detail: command,
            data: { toolCallId: "tool-1", command },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row?.fullDetail).toBe(command);
  });

  it("drops ACP command metadata when detail only repeats the command", () => {
    const command = "printf hello";
    const thread = makeThread({
      id: ThreadId.make("thread-acp-command-detail"),
      projectId: ProjectId.make("project-1"),
      title: "ACP command detail",
      activities: [
        makeActivity({
          id: EventId.make("acp-command-detail"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Terminal",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Terminal",
            detail: command,
            data: { kind: "execute", command },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    const [row] = group.activities;
    expect(row?.fullDetail).toBe(command);
  });

  it("does not show command output when the command input is missing", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-command-without-input"),
      projectId: ProjectId.make("project-1"),
      title: "Missing command input",
      activities: [
        makeActivity({
          id: EventId.make("command-without-input"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Command run",
          createdAt: "2026-09-01T00:00:00.000Z",
          payload: {
            itemType: "command_execution",
            title: "Command run",
            data: { rawOutput: { content: "output without command metadata" } },
          },
        }),
      ],
    });

    const [group] = buildThreadFeed(thread);
    expect(group?.type).toBe("activity-group");
    if (group?.type !== "activity-group") return;
    expect(group.activities[0]?.detail).toBeNull();
    expect(group.activities[0]?.fullDetail).toBeNull();
  });

  it("keeps setup failures visible without routine setup notices before or after a turn", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-worktree-setup"),
      projectId: ProjectId.make("project-1"),
      title: "Worktree setup",
      activities: [
        makeActivity({
          id: EventId.make("setup-requested"),
          kind: "setup-script.requested",
          summary: "Starting setup script",
          createdAt: "2026-08-30T00:00:00.000Z",
        }),
        makeActivity({
          id: EventId.make("setup-started"),
          kind: "setup-script.started",
          summary: "Setup script started",
          createdAt: "2026-08-30T00:00:01.000Z",
        }),
        makeActivity({
          id: EventId.make("setup-failed"),
          kind: "setup-script.failed",
          summary: "Setup script failed to start",
          createdAt: "2026-08-30T00:00:02.000Z",
          tone: "error",
          payload: { detail: "Setup command was not found" },
        }),
      ],
    });
    const latestTurn = {
      turnId: TurnId.make("turn-after-setup"),
      state: "running" as const,
      requestedAt: "2026-08-30T00:00:03.000Z",
      startedAt: "2026-08-30T00:00:04.000Z",
      completedAt: null,
      assistantMessageId: null,
    };

    for (const currentTurn of [null, latestTurn]) {
      const feed = buildThreadFeed({ ...thread, latestTurn: currentTurn });
      expect(feed).toMatchObject([
        {
          type: "activity-group",
          activities: [{ id: "setup-failed", status: "failure" }],
        },
      ]);
      const group = feed[0];
      if (group?.type !== "activity-group") throw new Error("Expected the setup failure group");
      expect(group.activities[0]?.copyText).toContain("Setup command was not found");
    }
  });

  it.each(["setup-script.requested", "setup-script.started"])(
    "keeps error-toned %s notices visible",
    (kind) => {
      const feed = buildThreadFeed(
        makeThread({
          id: ThreadId.make("thread-setup-error"),
          projectId: ProjectId.make("project-1"),
          title: "Setup error",
          activities: [
            makeActivity({
              id: EventId.make("setup-error"),
              kind,
              summary: "Setup failed",
              createdAt: "2026-08-30T00:00:00.000Z",
              tone: "error",
            }),
          ],
        }),
      );

      expect(feed).toMatchObject([
        { type: "activity-group", activities: [{ id: "setup-error", status: "failure" }] },
      ]);
    },
  );

  it("keeps historic work entries attributed to their turns", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-1"),
      projectId: ProjectId.make("project-1"),
      title: "Runtime warning thread",
      latestTurn: {
        turnId: TurnId.make("turn-latest"),
        state: "running",
        requestedAt: "2026-04-01T00:00:00.000Z",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      activities: [
        makeActivity({
          id: EventId.make("activity-old"),
          kind: "runtime.warning",
          summary: "Runtime warning",
          createdAt: "2026-04-01T00:00:02.000Z",
          turnId: TurnId.make("turn-old"),
          payload: {
            message: "Old warning",
          },
        }),
        makeActivity({
          id: EventId.make("activity-latest"),
          kind: "runtime.warning",
          summary: "Runtime warning",
          createdAt: "2026-04-01T00:00:03.000Z",
          turnId: TurnId.make("turn-latest"),
          payload: {
            message: "Latest warning",
          },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    expect(feed).toMatchObject([
      {
        type: "activity-group",
        turnId: "turn-old",
        activities: [{ id: "activity-old", turnId: "turn-old" }],
      },
      {
        type: "activity-group",
        turnId: "turn-latest",
        activities: [{ id: "activity-latest", turnId: "turn-latest" }],
      },
    ]);
  });

  it("drops runtime warnings with no displayable content", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-noise"),
      projectId: ProjectId.make("project-1"),
      title: "Warning noise thread",
      activities: [
        makeActivity({
          id: EventId.make("activity-noise"),
          kind: "runtime.warning",
          summary: "Claude system message 'background_tasks_changed' (no displayable text content)",
          createdAt: "2026-04-01T00:00:02.000Z",
          turnId: TurnId.make("turn-1"),
        }),
        makeActivity({
          id: EventId.make("activity-signal"),
          kind: "runtime.warning",
          summary: "Reconnecting... 2/5",
          createdAt: "2026-04-01T00:00:03.000Z",
          turnId: TurnId.make("turn-1"),
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    expect(feed).toMatchObject([
      {
        type: "activity-group",
        activities: [{ id: "activity-signal" }],
      },
    ]);
  });

  it("collapses matching tool lifecycle rows like desktop", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-2"),
      projectId: ProjectId.make("project-1"),
      title: "Collapsed tools",
      latestTurn: {
        turnId: TurnId.make("turn-1"),
        state: "completed",
        requestedAt: "2026-04-01T00:00:00.000Z",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:03.000Z",
        assistantMessageId: null,
      },
      activities: [
        makeActivity({
          id: EventId.make("tool-updated"),
          kind: "tool.updated",
          tone: "tool",
          summary: "Run tests",
          createdAt: "2026-04-01T00:00:01.000Z",
          turnId: TurnId.make("turn-1"),
          payload: {
            title: "Run tests",
            itemType: "command_execution",
            detail: "/bin/zsh -lc 'bun run test'",
          },
        }),
        makeActivity({
          id: EventId.make("tool-completed"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Run tests completed",
          createdAt: "2026-04-01T00:00:02.000Z",
          turnId: TurnId.make("turn-1"),
          payload: {
            title: "Run tests",
            itemType: "command_execution",
            detail: "/bin/zsh -lc 'bun run test'",
          },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    const group = feed[0];

    expect(group).toMatchObject({
      type: "activity-group",
    });
    if (!group || group.type !== "activity-group") {
      return;
    }

    expect(group.activities).toEqual([
      {
        id: "tool-completed",
        hasCommand: true,
        lifecycleStatus: "completed",
        createdAt: "2026-04-01T00:00:02.000Z",
        turnId: "turn-1",
        summary: "Run tests",
        detail: "bun run test",
        fullDetail: "/bin/zsh -lc 'bun run test'",
        copyText: "Run tests\nbun run test\n/bin/zsh -lc 'bun run test'",
        icon: "command",
        toolLike: true,
        status: "success",
      },
    ]);
  });

  it("keeps MCP inputs available to expanded mobile work rows", () => {
    const turnId = TurnId.make("turn-mcp");
    const thread = makeThread({
      id: ThreadId.make("thread-mcp"),
      projectId: ProjectId.make("project-1"),
      title: "Expandable MCP call",
      latestTurn: {
        turnId,
        state: "completed",
        requestedAt: "2026-04-01T00:00:00.000Z",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:03.000Z",
        assistantMessageId: null,
      },
      activities: [
        makeActivity({
          id: EventId.make("mcp-completed"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Call repository tool",
          createdAt: "2026-04-01T00:00:02.000Z",
          turnId,
          payload: {
            title: "Call repository tool",
            itemType: "mcp_tool_call",
            detail: "repository.search",
            status: "completed",
            data: {
              item: {
                server: "repository",
                tool: "search",
                arguments: { query: "work log" },
              },
            },
          },
        }),
      ],
    });

    const group = buildThreadFeed(thread)[0];
    expect(group).toMatchObject({ type: "activity-group" });
    if (!group || group.type !== "activity-group") {
      return;
    }

    expect(group.activities[0]?.icon).toBe("wrench");
    expect(group.activities[0]?.fullDetail).toContain('"query": "work log"');
    expect(group.activities[0]?.fullDetail).toContain("repository.search");
  });

  it("folds settled turn work while leaving the terminal answer visible", () => {
    const turnId = TurnId.make("turn-1");
    const thread = makeThread({
      id: ThreadId.make("thread-3"),
      projectId: ProjectId.make("project-1"),
      title: "Folded work",
      latestTurn: {
        turnId,
        state: "completed",
        requestedAt: "2026-04-01T00:00:00.000Z",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: "2026-04-01T00:00:18.000Z",
        assistantMessageId: MessageId.make("assistant-final"),
      },
      messages: [
        {
          id: MessageId.make("assistant-commentary"),
          role: "assistant",
          text: "I am checking.",
          turnId,
          streaming: false,
          createdAt: "2026-04-01T00:00:02.000Z",
          updatedAt: "2026-04-01T00:00:03.000Z",
        },
        {
          id: MessageId.make("assistant-final"),
          role: "assistant",
          text: "Done.",
          turnId,
          streaming: false,
          createdAt: "2026-04-01T00:00:17.000Z",
          updatedAt: "2026-04-01T00:00:18.000Z",
        },
      ],
      activities: [
        makeActivity({
          id: EventId.make("tool-completed"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Read files",
          createdAt: "2026-04-01T00:00:05.000Z",
          turnId,
          payload: {
            title: "Read files",
            itemType: "file_read",
            status: "completed",
          },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    const collapsed = deriveThreadFeedPresentation(feed, thread.latestTurn, new Set());
    expect(collapsed.map((entry) => entry.id)).toEqual(["turn-fold:turn-1", "assistant-final"]);
    expect(collapsed[0]).toMatchObject({
      type: "turn-fold",
      label: "Worked for 17s",
      expanded: false,
    });

    const withWarning = buildThreadFeed({
      ...thread,
      activities: [
        ...thread.activities,
        makeActivity({
          id: EventId.make("unconfirmed"),
          turnId,
          createdAt: "2026-04-01T00:00:19.000Z",
          tone: "error",
          kind: "provider.turn.steer.unconfirmed",
          summary: "Delivery unconfirmed",
          payload: { detail: "Check before resending." },
        }),
      ],
    });
    expect(
      deriveThreadFeedPresentation(withWarning, thread.latestTurn, new Set()).at(-1),
    ).toMatchObject({
      type: "activity-group",
      activities: [{ id: "unconfirmed" }],
    });

    const expanded = deriveThreadFeedPresentation(feed, thread.latestTurn, new Set([turnId]));
    expect(expanded.map((entry) => entry.id)).toEqual([
      "turn-fold:turn-1",
      "assistant-commentary",
      "tool-completed",
      "assistant-final",
    ]);
  });

  it("measures a steer-superseded turn from its user boundary through trailing work", () => {
    const firstTurnId = TurnId.make("turn-1");
    const secondTurnId = TurnId.make("turn-2");
    const thread = makeThread({
      id: ThreadId.make("thread-steered"),
      projectId: ProjectId.make("project-1"),
      title: "Steered work",
      latestTurn: {
        turnId: secondTurnId,
        state: "running",
        requestedAt: "2026-04-01T00:00:14.000Z",
        startedAt: "2026-04-01T00:00:14.000Z",
        completedAt: null,
        assistantMessageId: MessageId.make("assistant-next"),
      },
      messages: [
        {
          id: MessageId.make("user-1"),
          role: "user",
          text: "Do it once more.",
          turnId: null,
          streaming: false,
          createdAt: "2026-04-01T00:00:00.000Z",
          updatedAt: "2026-04-01T00:00:00.000Z",
        },
        {
          id: MessageId.make("assistant-commentary"),
          role: "assistant",
          text: "Kicking off call 1.",
          turnId: firstTurnId,
          streaming: false,
          createdAt: "2026-04-01T00:00:09.000Z",
          updatedAt: "2026-04-01T00:00:09.000Z",
        },
        {
          id: MessageId.make("user-2"),
          role: "user",
          text: "Actually do 15.",
          turnId: null,
          streaming: false,
          createdAt: "2026-04-01T00:00:14.000Z",
          updatedAt: "2026-04-01T00:00:14.000Z",
        },
        {
          id: MessageId.make("assistant-next"),
          role: "assistant",
          text: "One down - adjusting.",
          turnId: secondTurnId,
          streaming: true,
          createdAt: "2026-04-01T00:00:17.000Z",
          updatedAt: "2026-04-01T00:00:17.000Z",
        },
      ],
      activities: [
        makeActivity({
          id: EventId.make("work-1"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Ran command",
          createdAt: "2026-04-01T00:00:12.000Z",
          turnId: firstTurnId,
          payload: {
            title: "Ran command",
            itemType: "command_execution",
            status: "completed",
          },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    const collapsed = deriveThreadFeedPresentation(feed, thread.latestTurn, new Set());
    expect(collapsed.find((entry) => entry.type === "turn-fold")).toMatchObject({
      turnId: firstTurnId,
      label: "Worked for 12s",
    });
  });

  it("keeps an active turn expanded and classifies error-shaped tool output", () => {
    const turnId = TurnId.make("turn-running");
    const thread = makeThread({
      id: ThreadId.make("thread-4"),
      projectId: ProjectId.make("project-1"),
      title: "Running work",
      latestTurn: {
        turnId,
        state: "running",
        requestedAt: "2026-04-01T00:00:00.000Z",
        startedAt: "2026-04-01T00:00:01.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      activities: [
        makeActivity({
          id: EventId.make("tool-failed"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Run command",
          createdAt: "2026-04-01T00:00:05.000Z",
          turnId,
          payload: {
            title: "Run command",
            itemType: "command_execution",
            detail: "zsh: command not found: nope",
            status: "completed",
          },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    expect(deriveThreadFeedPresentation(feed, thread.latestTurn, new Set())).toEqual(feed);
    expect(feed[0]).toMatchObject({
      type: "activity-group",
      activities: [{ status: "failure" }],
    });
  });

  it.each([
    "Get-Widget is not recognized as the name of a cmdlet, function, script file, or operable program.",
    "A parameter cannot be found that matches parameter name 'DefinitelyMissing'.",
  ])("classifies PowerShell cmdlet output as a tool failure: %s", (detail) => {
    const turnId = TurnId.make("turn-powershell-failure");
    const thread = makeThread({
      id: ThreadId.make("thread-powershell-failure"),
      projectId: ProjectId.make("project-1"),
      title: "PowerShell failure",
      activities: [
        makeActivity({
          id: EventId.make("tool-powershell-failed"),
          kind: "tool.completed",
          tone: "tool",
          summary: "Run command",
          createdAt: "2026-04-01T00:00:05.000Z",
          turnId,
          payload: {
            title: "Run command",
            itemType: "command_execution",
            detail,
            status: "completed",
          },
        }),
      ],
    });

    expect(buildThreadFeed(thread)[0]).toMatchObject({
      type: "activity-group",
      activities: [{ status: "failure" }],
    });
  });

  it("only animates current tools and merges interleaved MCP updates by turn and call", () => {
    const turnId = TurnId.make("current");
    const latestTurn = {
      turnId,
      state: "running",
      startedAt: "2026-04-01T00:00:00.000Z",
      completedAt: null,
    } as const;
    const activity = (id: string, call: string, kind: string, status: string, summary: string) =>
      makeActivity({
        id: EventId.make(id),
        kind,
        summary,
        tone: "tool",
        turnId,
        createdAt: `2026-04-01T00:00:0${id}.000Z`,
        payload: { itemType: "mcp_tool_call", status, toolCallId: call },
      });
    const first = activity("1", "weather", "tool.started", "inProgress", "get weather started");
    const other = activity("2", "mail", "tool.updated", "inProgress", "get mail");
    const done = activity("3", "weather", "tool.completed", "completed", "Check weather");
    const build = (activities: OrchestrationThreadActivity[]) =>
      buildThreadFeed(
        makeThread({
          id: ThreadId.make("t"),
          projectId: ProjectId.make("p"),
          title: "T",
          activities,
        }),
      );
    const rows = (
      feed: ThreadFeedEntry[],
      working: string | null = latestTurn.startedAt,
      turn: Parameters<typeof deriveThreadFeedPresentation>[1] = latestTurn,
    ) =>
      deriveThreadFeedPresentation(feed, turn, new Set([turnId]), new Set(), working).flatMap((e) =>
        e.type === "activity-group" ? e.activities : [],
      );
    const feed = build([first]);
    expect(rows(feed)).toMatchObject([{ summary: "Get weather", live: true }]);
    expect(rows(feed, null)).toEqual([]);
    expect(
      rows(feed, latestTurn.startedAt, {
        ...latestTurn,
        state: "completed",
        completedAt: "2026-04-01T00:00:10.000Z",
      }),
    ).toEqual([]);
    expect(
      rows(feed, latestTurn.startedAt, { ...latestTurn, turnId: TurnId.make("next") }),
    ).toEqual([]);
    const concurrent = build([first, other]);
    const expanded = deriveThreadFeedPresentation(
      concurrent,
      latestTurn,
      new Set(),
      new Set(["1"]),
      latestTurn.startedAt,
    );
    expect(
      expanded.flatMap((e) => (e.type === "activity-group" ? e.activities : [])),
    ).toMatchObject([
      { summary: "Get weather", itemType: "mcp_tool_call" },
      { summary: "Get mail", live: true },
    ]);
    const finished = build([first, other, done]);
    expect(finished).toMatchObject([
      { activities: [{ summary: "Get mail" }, { summary: "Check weather" }] },
    ]);
    expect(rows(finished)).toMatchObject([{ summary: "Get mail", live: true }]);
    expect(rows(finished, null)).toMatchObject([{ summary: "Check weather" }]);
    expect(rows(build([first, done]))).toMatchObject([{ summary: "Check weather", live: true }]);
    expect(
      rows(build([first, activity("2", "weather", "tool.completed", "failed", "Check weather")]))[0]
        ?.live,
    ).toBeFalsy();
    expect(
      rows(build([first, activity("2", "weather", "tool.completed", "stopped", "Check weather")])),
    ).toEqual([]);
  });

  it("models work-log overflow as list rows", () => {
    const activity = (
      id: string,
      createdAt: string,
      status: ThreadFeedActivity["status"] = "success",
    ): ThreadFeedActivity => ({
      id,
      createdAt,
      turnId: null,
      summary: `Tool ${id}`,
      detail: null,
      fullDetail: null,
      copyText: id,
      icon: "command",
      toolLike: true,
      status,
    });
    const feed: ThreadFeedEntry[] = [
      {
        type: "activity-group",
        id: "work-group-1",
        createdAt: "2026-04-01T00:00:01.000Z",
        turnId: null,
        activities: [
          activity("activity-1", "2026-04-01T00:00:01.000Z"),
          activity("activity-neutral", "2026-04-01T00:00:02.000Z", "neutral"),
          activity("activity-2", "2026-04-01T00:00:03.000Z"),
          activity("activity-3", "2026-04-01T00:00:04.000Z"),
        ],
      },
    ];

    const collapsed = deriveThreadFeedPresentation(feed, null, new Set());
    expect(collapsed.map((entry) => entry.id)).toEqual(["activity-3", "work-toggle:work-group-1"]);
    expect(collapsed[1]).toMatchObject({
      type: "work-toggle",
      groupId: "work-group-1",
      hiddenCount: 2,
      expanded: false,
    });

    const expanded = deriveThreadFeedPresentation(feed, null, new Set(), new Set(["work-group-1"]));
    expect(expanded.slice(0, 3)).toMatchObject([
      { revealedByExpansion: true },
      { revealedByExpansion: true },
      { revealedByExpansion: false },
    ]);
    expect(expanded.map((entry) => entry.id)).toEqual([
      "activity-1",
      "activity-2",
      "activity-3",
      "work-toggle:work-group-1",
    ]);
    expect(expanded.at(-1)).toMatchObject({
      type: "work-toggle",
      expanded: true,
    });
  });
});

describe("quiet timeline: nested agents", () => {
  it("keeps a nested agent's terminal row but hides its background work", () => {
    const thread = makeThread({
      id: ThreadId.make("thread-nested"),
      projectId: ProjectId.make("project-1"),
      title: "Nested agents",
      activities: [
        // A subagent's own shell: internal, covered by the owner's liveness.
        makeActivity({
          id: EventId.make("shell-done"),
          kind: "task.completed",
          summary: "Task completed",
          createdAt: "2026-04-01T00:00:02.000Z",
          payload: { taskId: "sh-1", agentId: "owner", agentKind: "background" },
        }),
        makeActivity({
          id: EventId.make("legacy-mcp-done"),
          kind: "task.completed",
          summary: "Export finished",
          createdAt: "2026-04-01T00:00:02.500Z",
          payload: { taskId: "export", taskType: "mcp_task", agentId: "owner", agentKind: "agent" },
        }),
        // A nested AGENT's completion: mobile has no Agents sheet, so this
        // terminal row is the only signal it ever finished.
        makeActivity({
          id: EventId.make("nested-done"),
          kind: "task.completed",
          summary: "Task completed",
          createdAt: "2026-04-01T00:00:03.000Z",
          payload: { taskId: "n-1", agentId: "owner", agentKind: "agent" },
        }),
      ],
    });

    const feed = buildThreadFeed(thread);
    const ids = feed.flatMap((entry) =>
      entry.type === "activity-group" ? entry.activities.map((row) => row.id) : [],
    );
    expect(ids).toContain("nested-done");
    expect(ids).not.toContain("shell-done");
  });
});
