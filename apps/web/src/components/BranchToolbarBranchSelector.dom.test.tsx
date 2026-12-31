// @vitest-environment happy-dom
import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { WORKTREE_CHANGE_BLOCKED_REASON } from "@notcodex/client-runtime/state/worktree-change";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { BranchToolbarBranchSelector } from "./BranchToolbarBranchSelector";

const h = vi.hoisted(() => ({
  calls: [] as Array<string>,
  commands: {
    stop: vi.fn(),
    update: vi.fn(),
    switchRef: vi.fn(),
    createRef: vi.fn(),
  },
  notify: vi.fn(),
  override: vi.fn(),
  thread: null as unknown,
}));

vi.mock("@legendapp/list/react", () => ({
  LegendList: ({
    data,
    renderItem,
  }: {
    data: string[];
    renderItem: (row: { item: string; index: number }) => React.ReactNode;
  }) => <div>{data.map((item, index) => renderItem({ item, index }))}</div>,
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (select: (store: unknown) => unknown) =>
    select({
      getDraftSession: () => null,
      getDraftThreadByRef: () => null,
      setDraftThreadContext: () => {},
    }),
}));
vi.mock("../lib/openPullRequestLink", () => ({ useOpenPrLink: () => () => {} }));
vi.mock("../state/entities", () => ({
  useThread: () => h.thread,
  useProject: () => ({ id: "project", workspaceRoot: "/repo" }),
}));
vi.mock("../state/queries", () => {
  const refs = [
    { name: "topic", current: true, isDefault: false, isRemote: false, worktreePath: "/tree" },
    { name: "main", current: false, isDefault: true, isRemote: false, worktreePath: null },
    { name: "local", current: false, isDefault: false, isRemote: false, worktreePath: null },
    { name: "other", current: false, isDefault: false, isRemote: false, worktreePath: "/other" },
  ];
  const state = {
    refs,
    data: { refs, nextCursor: null, totalCount: refs.length },
    isPending: false,
    refresh: () => {},
    loadNext: () => {},
  };
  return { usePaginatedBranches: () => state };
});
vi.mock("../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { refName: "topic" }, refresh: () => {} }),
}));
vi.mock("../state/threads", () => ({
  threadEnvironment: { stopSession: "stop", updateMetadata: "update" },
}));
vi.mock("../state/vcs", () => ({
  vcsEnvironment: { switchRef: "switchRef", createRef: "createRef", status: () => null },
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: keyof typeof h.commands) => h.commands[command],
}));
vi.mock("./ThreadStatusIndicators", () => ({
  ChangeRequestStatusIcon: () => null,
  prStatusIndicator: () => null,
  resolveThreadPr: () => null,
}));
vi.mock("./ui/toast", () => ({
  toastManager: { add: h.notify },
  stackedThreadToast: (toast: unknown) => toast,
}));

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  h.calls.length = 0;
  h.notify.mockReset();
  h.override.mockReset();
  for (const [name, command] of Object.entries(h.commands)) {
    command.mockReset().mockImplementation(async () => {
      h.calls.push(name);
      return AsyncResult.success({ refName: "main" });
    });
  }
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function open(session: { status: string; activeTurnId: string | null }) {
  h.thread = {
    id: ThreadId.make("thread"),
    environmentId: EnvironmentId.make("local"),
    projectId: "project",
    branch: "topic",
    worktreePath: "/tree",
    session,
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <BranchToolbarBranchSelector
        environmentId={EnvironmentId.make("local")}
        threadId={ThreadId.make("thread")}
        envLocked
        startFromOrigin={false}
        onStartFromOriginChange={() => {}}
        onActiveThreadBranchOverrideChange={h.override}
      />,
    ),
  );
  await act(async () => document.querySelector("button")!.click());
}

const option = (name: string) => {
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) =>
    element.textContent?.startsWith(name),
  );
  if (!row) throw new Error("Missing option " + name);
  return row;
};
const choose = (name: string) => act(async () => option(name).click());

it("blocks refs in another folder during a running turn and says why", async () => {
  await open({ status: "running", activeTurnId: "turn" });
  expect(document.body.textContent).toContain(WORKTREE_CHANGE_BLOCKED_REASON);
  for (const name of ["main", "other"]) {
    expect(option(name).getAttribute("aria-disabled")).toBe("true");
    await choose(name);
  }
  expect(h.calls).toEqual([]);

  expect(option("local").getAttribute("aria-disabled")).not.toBe("true");
  await choose("local");
  expect(h.calls).toEqual(["switchRef", "update"]);
});

it("waits for the stop before it changes the folder", async () => {
  let finishStop!: () => void;
  h.commands.stop.mockImplementation(async () => {
    h.calls.push("stop");
    await new Promise<void>((resolve) => (finishStop = resolve));
    return AsyncResult.success({});
  });
  await open({ status: "ready", activeTurnId: null });
  expect(document.body.textContent).not.toContain(WORKTREE_CHANGE_BLOCKED_REASON);
  await choose("main");
  expect(h.calls).toEqual(["stop"]);
  await act(async () => finishStop());
  expect(h.calls).toEqual(["stop", "switchRef", "update"]);
  expect(h.commands.update.mock.calls[0]?.[0]).toMatchObject({
    input: { branch: "main", worktreePath: null },
  });
});

it.each(["main", "other"])("keeps the folder when the stop fails (%s)", async (name) => {
  h.commands.stop.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("offline"))));
  await open({ status: "ready", activeTurnId: null });
  await choose(name);
  expect(h.calls).toEqual([]);
  expect(h.notify).toHaveBeenCalledWith(
    expect.objectContaining({ type: "error", description: "offline" }),
  );
});

it("stops a failed session that still names its last turn, then changes the folder", async () => {
  await open({ status: "error", activeTurnId: "turn" });
  expect(document.body.textContent).not.toContain(WORKTREE_CHANGE_BLOCKED_REASON);
  await choose("other");
  expect(h.calls).toEqual(["stop", "update"]);
});

it("does not pass a branch to the next chat when a checkout finishes late", async () => {
  let finishCheckout!: () => void;
  h.commands.switchRef.mockImplementation(async () => {
    await new Promise<void>((resolve) => (finishCheckout = resolve));
    return AsyncResult.success({ refName: "local" });
  });
  await open({ status: "ready", activeTurnId: null });
  await choose("local");
  await act(async () => root.render(null));
  await act(async () => finishCheckout());
  expect(h.commands.update).toHaveBeenCalledWith(
    expect.objectContaining({
      input: { threadId: "thread", branch: "local", worktreePath: "/tree" },
    }),
  );
  expect(h.override).not.toHaveBeenCalled();
});

it("reports a refused metadata update", async () => {
  h.commands.update.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("refused"))));
  await open({ status: "ready", activeTurnId: null });
  await choose("local");
  expect(h.override).toHaveBeenCalledWith("local");
  expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ description: "refused" }));
});
