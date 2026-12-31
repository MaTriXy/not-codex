// @vitest-environment happy-dom
import { EnvironmentId, MessageId, TurnId } from "@notcodex/contracts";
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("@legendapp/list/react", () => ({
  LegendList: (props: {
    data: Array<{ id: string }>;
    renderItem: (args: { item: { id: string } }) => ReactNode;
  }) => (
    <div>
      {props.data.map((item) => (
        <div key={item.id}>{props.renderItem({ item })}</div>
      ))}
    </div>
  ),
}));
vi.mock("@pierre/diffs/react", () => ({ FileDiff: () => null }));

import { MessagesTimeline } from "./MessagesTimeline";

const CREATED_AT = "2026-03-17T19:12:28.000Z";
const turnId = TurnId.make("turn");
type TimelineProps = Parameters<typeof MessagesTimeline>[0];

function tool(program: string, status: "inProgress" | "completed" | "failed" = "inProgress") {
  return {
    id: `entry-${program}`,
    kind: "work" as const,
    createdAt: CREATED_AT,
    entry: {
      id: program,
      toolCallId: program,
      createdAt: CREATED_AT,
      turnId,
      label: program,
      tone: "tool" as const,
      itemType: "command_execution" as const,
      command: `${program} test`,
      toolLifecycleStatus: status,
    },
  };
}

function message(id: string, role: "user" | "assistant") {
  return {
    id: `entry-${id}`,
    kind: "message" as const,
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role,
      text: id,
      turnId: role === "user" ? null : turnId,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
    },
  };
}

function timeline(
  timelineEntries: TimelineProps["timelineEntries"],
  props: Partial<TimelineProps> = {},
) {
  return (
    <MessagesTimeline
      isWorking
      activeTurnInProgress
      activeTurnStartedAt={CREATED_AT}
      listRef={createRef()}
      latestTurn={{ turnId, state: "running", startedAt: CREATED_AT, completedAt: null }}
      runningTurnId={turnId}
      turnDiffSummaries={[]}
      routeThreadKey="environment-local:thread-1"
      onOpenTurnDiff={() => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={EnvironmentId.make("environment-local")}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      contentInsetEndAdjustment={0}
      liveFollowEnabled
      onIsAtEndChange={() => {}}
      onManualNavigation={() => {}}
      {...props}
      timelineEntries={timelineEntries}
    />
  );
}

let host: HTMLElement;
let root: Root;
const render = (node: ReactNode) => act(() => root.render(node));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("holds a quick tool label for one second and names the real tool meanwhile", () => {
  render(timeline([tool("lint")]));
  expect(host.textContent).toContain("Running lint");
  render(timeline([tool("lint", "completed"), tool("vitest")]));
  expect(host.textContent).toContain("Running lint");
  expect(host.textContent).not.toContain("Running vitest");
  expect(host.querySelector("button[aria-label='Running vitest']")).not.toBeNull();
  act(() => vi.advanceTimersByTime(1_000));
  expect(host.textContent).toContain("Running vitest");
  expect(host.textContent).not.toContain("lint");
});

it("shows a failed tool at once, and Thinking one second later", () => {
  render(timeline([tool("lint")]));
  render(timeline([tool("lint", "failed")]));
  expect(host.querySelector("[aria-label='Tool call failed']")).not.toBeNull();
  expect(host.textContent).not.toContain("Thinking");
  act(() => vi.advanceTimersByTime(1_000));
  expect(host.textContent).toContain("Thinking");
  expect(host.querySelector("[aria-label='Tool call failed']")).toBeNull();
});

it("drops the held label for approvals, waiting states and the end of the turn", () => {
  const held = () => {
    render(timeline([tool("lint")]));
    render(timeline([tool("lint", "completed"), tool("vitest")]));
    expect(host.textContent).toContain("Running lint");
  };
  held();
  render(timeline([tool("lint", "completed"), tool("vitest")], { waitingForInput: true }));
  expect(host.textContent).not.toContain("Running lint");
  held();
  render(
    timeline([tool("lint", "completed"), tool("vitest", "completed")], {
      waitingLabel: "Waiting on 2 subagents",
    }),
  );
  expect(host.textContent).toContain("Waiting on 2 subagents");
  expect(host.textContent).not.toContain("Running lint");
  held();
  render(
    timeline([tool("lint", "completed"), tool("vitest", "completed")], {
      isWorking: false,
      activeTurnInProgress: false,
      runningTurnId: null,
    }),
  );
  expect(host.textContent).not.toContain("Running");
});

it("does not carry a label below a new prompt", () => {
  render(timeline([message("first", "user"), tool("lint")]));
  expect(host.textContent).toContain("Running lint");
  render(timeline([message("first", "user"), tool("lint", "completed"), message("steer", "user")]));
  const live = host.querySelector("[data-timeline-row-kind='thinking']")!;
  expect(live.textContent).toContain("Thinking");
  expect(live.textContent).not.toContain("lint");
});

it("keeps the last label after commentary without a second fade", () => {
  render(timeline([tool("lint")]));
  act(() => vi.advanceTimersByTime(1_000));
  render(timeline([tool("lint", "completed"), tool("vitest")]));
  const live = () => host.querySelector("[data-timeline-row-id='live-activity-row']")!;
  expect(live().querySelector("[class*='starting:opacity-0']")).not.toBeNull();
  render(
    timeline([
      tool("lint", "completed"),
      tool("vitest", "completed"),
      message("commentary", "assistant"),
    ]),
  );
  expect(live().textContent).toContain("Running vitest");
  expect(live().querySelector("[class*='starting:opacity-0']")).toBeNull();
  act(() => vi.advanceTimersByTime(1_000));
  expect(live().textContent).toContain("Thinking");
});

it("holds labels per thread and per timeline", () => {
  const side = { routeThreadKey: "environment-local:side" };
  render([
    <div key="a">{timeline([tool("lint")])}</div>,
    <div key="b">{timeline([tool("cargo")], side)}</div>,
  ]);
  render([
    <div key="a">{timeline([tool("lint", "completed"), tool("vitest")])}</div>,
    <div key="b">{timeline([tool("cargo")], side)}</div>,
  ]);
  expect(host.children[0]?.textContent).toContain("Running lint");
  expect(host.children[1]?.textContent).toContain("Running cargo");
  // The same timeline moved to another thread starts clean.
  render([
    <div key="a">
      {timeline([tool("vitest")], { routeThreadKey: "environment-local:thread-2" })}
    </div>,
  ]);
  expect(host.textContent).toContain("Running vitest");
});
