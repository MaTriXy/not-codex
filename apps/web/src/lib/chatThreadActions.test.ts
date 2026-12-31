import { scopeProjectRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@notcodex/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  resolveThreadActionProjectRef,
  requestNewThread,
  resolveNewDraftStartFromOrigin,
  startNewLocalThreadFromContext,
  startNewThreadFromContext,
  startNewThreadInProjectFromContext,
  type ChatThreadActionContext,
} from "./chatThreadActions";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const FALLBACK_PROJECT_ID = ProjectId.make("project-2");

function createContext(overrides: Partial<ChatThreadActionContext> = {}): ChatThreadActionContext {
  return {
    activeDraftThread: null,
    activeThread: undefined,
    defaultProjectRef: scopeProjectRef(ENVIRONMENT_ID, FALLBACK_PROJECT_ID),
    handleNewThread: async () => {},
    ...overrides,
  };
}

describe("requestNewThread", () => {
  async function run(input: { shiftKey?: boolean; projectCount: number; filtered?: boolean }) {
    const handleNewThread = vi.fn(async () => {});
    const openPicker = vi.fn();
    await requestNewThread(createContext({ handleNewThread }), {
      shiftKey: input.shiftKey ?? false,
      projectCount: input.projectCount,
      filteredProjectRef: input.filtered ? scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID) : null,
      openPicker,
    });
    return { handleNewThread, openPicker };
  }

  it("creates in the filtered project without the picker", async () => {
    const { handleNewThread, openPicker } = await run({ projectCount: 3, filtered: true });
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(
      scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
    );
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("opens the picker when several projects remain", async () => {
    const { handleNewThread, openPicker } = await run({ projectCount: 2 });
    expect(handleNewThread).not.toHaveBeenCalled();
    expect(openPicker).toHaveBeenCalledOnce();
  });

  it("keeps shift+click on the current project", async () => {
    const { handleNewThread, openPicker } = await run({
      shiftKey: true,
      projectCount: 3,
      filtered: true,
    });
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(
      scopeProjectRef(ENVIRONMENT_ID, FALLBACK_PROJECT_ID),
      expect.anything(),
    );
    expect(openPicker).not.toHaveBeenCalled();
  });
});

describe("chatThreadActions", () => {
  it("only applies the start-from-origin default to new worktree drafts", () => {
    expect(
      resolveNewDraftStartFromOrigin({
        envMode: "worktree",
        newWorktreesStartFromOrigin: true,
      }),
    ).toBe(true);
    expect(
      resolveNewDraftStartFromOrigin({
        envMode: "local",
        newWorktreesStartFromOrigin: true,
      }),
    ).toBe(false);
  });

  it("prefers the active draft thread project when resolving thread actions", () => {
    const projectRef = resolveThreadActionProjectRef(
      createContext({
        activeDraftThread: {
          environmentId: ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          branch: "feature/refactor",
          worktreePath: "/tmp/worktree",
          envMode: "worktree",
          startFromOrigin: true,
        },
      }),
    );

    expect(projectRef).toEqual(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  });

  it("falls back to the default project ref when there is no active thread context", () => {
    const projectRef = resolveThreadActionProjectRef(
      createContext({
        defaultProjectRef: scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
      }),
    );

    expect(projectRef).toEqual(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  });

  it("starts a contextual new thread from the active draft thread", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(async () => {});

    const didStart = await startNewThreadFromContext(
      createContext({
        activeDraftThread: {
          environmentId: ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          branch: "feature/refactor",
          worktreePath: "/tmp/worktree",
          envMode: "worktree",
          startFromOrigin: true,
        },
        handleNewThread,
      }),
    );

    expect(didStart).toBe(true);
    expect(handleNewThread).toHaveBeenCalledWith(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), {
      branch: "feature/refactor",
      worktreePath: "/tmp/worktree",
      envMode: "worktree",
      startFromOrigin: true,
    });
  });

  it("preserves an explicitly disabled origin base in contextual thread options", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(async () => {});

    await startNewThreadFromContext(
      createContext({
        activeDraftThread: {
          environmentId: ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          branch: "feature/refactor",
          worktreePath: "/tmp/worktree",
          envMode: "worktree",
          startFromOrigin: false,
        },
        handleNewThread,
      }),
    );

    expect(handleNewThread).toHaveBeenCalledWith(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), {
      branch: "feature/refactor",
      worktreePath: "/tmp/worktree",
      envMode: "worktree",
      startFromOrigin: false,
    });
  });

  it("does not carry branch or worktree context into a different project", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(async () => {});
    const targetProjectRef = scopeProjectRef(ENVIRONMENT_ID, FALLBACK_PROJECT_ID);

    await startNewThreadInProjectFromContext(
      createContext({
        activeThread: {
          environmentId: ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          branch: "feature/refactor",
          worktreePath: "/tmp/worktree",
        },
        handleNewThread,
      }),
      targetProjectRef,
    );

    expect(handleNewThread).toHaveBeenCalledWith(targetProjectRef);
  });

  it("delegates the target environment defaults to the new-thread handler", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(async () => {});

    const didStart = await startNewLocalThreadFromContext(
      createContext({
        defaultProjectRef: scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
        handleNewThread,
      }),
    );

    expect(didStart).toBe(true);
    expect(handleNewThread).toHaveBeenCalledWith(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  });

  it("does not start a thread when there is no project context", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(async () => {});

    const didStart = await startNewThreadFromContext(
      createContext({
        defaultProjectRef: null,
        handleNewThread,
      }),
    );

    expect(didStart).toBe(false);
    expect(handleNewThread).not.toHaveBeenCalled();
  });
});
