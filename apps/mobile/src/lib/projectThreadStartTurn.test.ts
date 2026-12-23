import { it, expect, vi } from "vite-plus/test";
import {
  ProjectId,
  ProviderInstanceId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
} from "@notcodex/contracts";
import { buildProjectThreadStartTurnInput } from "./projectThreadStartTurn";

vi.mock("./uuid", () => ({ randomHex: () => "deadbeef" }));

it("reuses the command UUID for the temporary branch on mobile outbox replay", () => {
  const draft = {
    projectId: ProjectId.make("project"),
    projectCwd: "/project",
    threadId: "thread",
    commandId: "aabbccdd-4830-4c8b-9531-8db39076a584",
    messageId: "message",
    createdAt: "2026-02-01T00:00:00.000Z",
    text: "Create a branch",
    attachments: [],
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: "approval-required",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    workspaceMode: "worktree",
    branch: "main",
    worktreePath: null,
    startFromOrigin: true,
  } as const;
  const build = () => buildProjectThreadStartTurnInput({ ...draft, deferredWorktreeLaunch: true });
  const immediate = build();
  expect(immediate.bootstrap.prepareWorktree?.branch).toBe("notcodex/aabbccdd");
  expect(build()).toEqual(immediate);
  const legacy = buildProjectThreadStartTurnInput(draft);
  expect(legacy.bootstrap.prepareWorktree?.branch).toBe("notcodex/deadbeef");
  expect(legacy).not.toHaveProperty("messageDispatchSource");
  const local = buildProjectThreadStartTurnInput({
    ...draft,
    workspaceMode: "local",
    deferredRootLaunch: true,
  });
  expect(local).toMatchObject({ messageDispatchSource: "mobile", deferredRootLaunch: true });
  expect(local.bootstrap).not.toHaveProperty("prepareWorktree");
  const existing = buildProjectThreadStartTurnInput({
    ...draft,
    workspaceMode: "local",
    worktreePath: "/existing",
    deferredExistingWorktreeLaunch: true,
  });
  expect(existing).toMatchObject({
    messageDispatchSource: "mobile",
    deferredExistingWorktreeLaunch: true,
    bootstrap: { createThread: { worktreePath: "/existing" } },
  });
});
