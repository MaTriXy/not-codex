import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@notcodex/client-runtime/state/shell";
import {
  EnvironmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadStatus } from "../threads/threadPresentation";
import { buildHomeThreadGroups } from "./homeThreadList";
import { nextThreadListTick, lifecycleActions } from "./threadLifecycle";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return {
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
    settledOverride: input.settledOverride ?? null,
    settledAt: input.settledAt ?? null,
  };
}

const NOW = Date.parse("2026-06-29T00:00:00.000Z");

function buildGroups(
  projects: ReadonlyArray<EnvironmentProject>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  overrides: Partial<Parameters<typeof buildHomeThreadGroups>[0]> = {},
) {
  return buildHomeThreadGroups({
    projects,
    threads,
    environmentId: null,
    searchQuery: "",
    projectSortOrder: "updated_at",
    threadSortOrder: "updated_at",
    projectGroupingMode: "repository",
    now: NOW,
    ...overrides,
  });
}

it("shows background waits on phone and tablet thread rows", () => {
  const shell = {
    taskId: "shell",
    activityId: EventId.make("start"),
    startedAt: "2026-01-01T00:00:00Z",
    taskType: "local_bash",
  } as const;
  const thread = makeThread({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make("one"),
    projectId: ProjectId.make("p"),
    title: "Build",
  });
  expect(resolveThreadStatus({ ...thread, delegatedActivity: "working" })?.kind).toBe("working");
  expect(resolveThreadStatus({ ...thread, delegatedActivity: "input" })?.kind).toBe(
    "awaiting-input",
  );
  expect(resolveThreadStatus({ ...thread, backgroundTasks: [shell] })).toBeNull();
  const waiting = { ...thread, backgroundTasks: [{ ...shell, wait: "working" }] } as const;
  expect(resolveThreadStatus(waiting)?.kind).toBe("working");
  const pending = { ...thread, backgroundTasks: [{ ...shell, wait: "input" }] } as const;
  expect(resolveThreadStatus(pending)?.kind).toBe("awaiting-input");
  expect(resolveThreadStatus({ ...pending, hasPendingApprovals: true })?.kind).toBe(
    "pending-approval",
  );
});

describe("buildHomeThreadGroups", () => {
  it("places pinned threads in one durable cross-project shelf", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const firstProject = makeProject({
      environmentId,
      id: ProjectId.make("project-1"),
      title: "First",
    });
    const secondProject = makeProject({
      environmentId,
      id: ProjectId.make("project-2"),
      title: "Second",
    });
    const threads = [
      makeThread({
        environmentId,
        id: ThreadId.make("thread-second"),
        projectId: secondProject.id,
        title: "Second pinned",
        pinnedAt: "2026-06-03T00:00:00.000Z",
        pinOrderKey: "t",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("thread-regular"),
        projectId: firstProject.id,
        title: "Regular",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("thread-first"),
        projectId: firstProject.id,
        title: "First pinned",
        pinnedAt: "2026-06-02T00:00:00.000Z",
        pinOrderKey: "g",
      }),
    ];

    const groups = buildGroups([firstProject, secondProject], threads, {
      projectGroupingMode: "separate",
    });

    expect(groups[0]?.key).toBe("pinned-threads");
    expect(groups[0]?.threads.map((thread) => thread.id)).toEqual([
      "thread-first",
      "thread-second",
    ]);
    expect(
      groups.flatMap((group) => group.threads).filter((thread) => thread.pinnedAt != null),
    ).toHaveLength(2);
    expect(groups[1]?.threads.map((thread) => thread.id)).toEqual(["thread-regular"]);
  });

  it("sorts the newest thread first regardless of snapshot order", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const project = makeProject({
      environmentId,
      id: ProjectId.make("project-1"),
      title: "Not Codex",
    });
    const threads = [
      makeThread({
        environmentId,
        id: ThreadId.make("thread-old"),
        projectId: project.id,
        title: "Older thread",
        updatedAt: "2026-06-02T00:00:00.000Z",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("thread-new"),
        projectId: project.id,
        title: "Newer thread",
        updatedAt: "2026-06-03T00:00:00.000Z",
      }),
    ];

    expect(buildGroups([project], threads)[0]?.threads.map((thread) => thread.id)).toEqual([
      "thread-new",
      "thread-old",
    ]);
  });

  it("supports independent project and thread creation-time sorting", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const olderProject = makeProject({
      environmentId,
      id: ProjectId.make("project-older"),
      title: "Older project",
    });
    const newerProject = makeProject({
      environmentId,
      id: ProjectId.make("project-newer"),
      title: "Newer project",
    });
    const threads = [
      makeThread({
        environmentId,
        id: ThreadId.make("old-created"),
        projectId: olderProject.id,
        title: "Updated recently",
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-05T00:00:00.000Z",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("new-created"),
        projectId: olderProject.id,
        title: "Created recently",
        createdAt: "2026-06-04T00:00:00.000Z",
        updatedAt: "2026-06-04T00:00:00.000Z",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("newest-project-thread"),
        projectId: newerProject.id,
        title: "Newest project",
        createdAt: "2026-06-06T00:00:00.000Z",
      }),
    ];

    const groups = buildGroups([olderProject, newerProject], threads, {
      projectSortOrder: "created_at",
      threadSortOrder: "created_at",
      projectGroupingMode: "separate",
    });

    expect(groups.map((group) => group.representative.id)).toEqual([
      "project-newer",
      "project-older",
    ]);
    expect(groups[1]?.threads.map((thread) => thread.id)).toEqual(["new-created", "old-created"]);
  });

  it("filters both projects and threads to one environment", () => {
    const localEnvironmentId = EnvironmentId.make("environment-local");
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("project-local"),
        title: "Local",
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("project-remote"),
        title: "Remote",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        id: ThreadId.make(`thread-${project.id}`),
        projectId: project.id,
        title: project.title,
      }),
    );

    const groups = buildGroups(projects, threads, { environmentId: remoteEnvironmentId });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.representative.environmentId).toBe(remoteEnvironmentId);
    expect(groups[0]?.threads.map((thread) => thread.environmentId)).toEqual([remoteEnvironmentId]);
  });

  it("matches web repository, repository-path, and separate grouping modes", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const repositoryIdentity = {
      canonicalKey: "github.com/notcodex/notcodex",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:notcodex/notcodex.git",
      },
      provider: "github",
      owner: "notcodex",
      name: "notcodex",
      displayName: "Not Codex",
      rootPath: "/workspaces/notcodex",
    };
    const projects = [
      makeProject({
        environmentId,
        id: ProjectId.make("project-web"),
        title: "Web",
        workspaceRoot: "/workspaces/notcodex/apps/web",
        repositoryIdentity,
      }),
      makeProject({
        environmentId,
        id: ProjectId.make("project-mobile"),
        title: "Mobile",
        workspaceRoot: "/workspaces/notcodex/apps/mobile",
        repositoryIdentity,
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId,
        id: ThreadId.make(`thread-${project.id}`),
        projectId: project.id,
        title: project.title,
      }),
    );

    expect(buildGroups(projects, threads, { projectGroupingMode: "repository" })).toHaveLength(1);
    expect(buildGroups(projects, threads, { projectGroupingMode: "repository_path" })).toHaveLength(
      2,
    );
    expect(buildGroups(projects, threads, { projectGroupingMode: "separate" })).toHaveLength(2);
  });

  it("default view shows only threads from the last 5 days", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const project = makeProject({
      environmentId,
      id: ProjectId.make("project-1"),
      title: "Not Codex",
    });
    const threads = [
      makeThread({
        environmentId,
        id: ThreadId.make("recent-1"),
        projectId: project.id,
        title: "Today",
        updatedAt: "2026-06-28T00:00:00.000Z",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("recent-2"),
        projectId: project.id,
        title: "Within window",
        updatedAt: "2026-06-25T00:00:00.000Z",
      }),
      makeThread({
        environmentId,
        id: ThreadId.make("old"),
        projectId: project.id,
        title: "Two weeks ago",
        updatedAt: "2026-06-14T00:00:00.000Z",
      }),
    ];

    const group = buildGroups([project], threads)[0];
    // Default view trims to recent threads...
    expect(group?.recentThreads.map((thread) => thread.id)).toEqual(["recent-1", "recent-2"]);
    // ...while full history stays available for the expanded view.
    expect(group?.threads.map((thread) => thread.id)).toEqual(["recent-1", "recent-2", "old"]);
  });

  it("falls back to the most recent 3 threads when none are within 5 days", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const project = makeProject({
      environmentId,
      id: ProjectId.make("project-1"),
      title: "Not Codex",
    });
    const threads = ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"].map(
      (day, index) =>
        makeThread({
          environmentId,
          id: ThreadId.make(`thread-${index}`),
          projectId: project.id,
          title: `Thread ${index}`,
          updatedAt: `${day}T00:00:00.000Z`,
        }),
    );

    const group = buildGroups([project], threads)[0];
    expect(group?.recentThreads.map((thread) => thread.id)).toEqual([
      "thread-4",
      "thread-3",
      "thread-2",
    ]);
    expect(group?.threads).toHaveLength(5);
  });

  it("does not apply the recency window while searching", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const project = makeProject({
      environmentId,
      id: ProjectId.make("project-1"),
      title: "Not Codex",
    });
    const threads = ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"].map(
      (day, index) =>
        makeThread({
          environmentId,
          id: ThreadId.make(`thread-${index}`),
          projectId: project.id,
          title: `Thread ${index}`,
          updatedAt: `${day}T00:00:00.000Z`,
        }),
    );

    const group = buildGroups([project], threads, { searchQuery: "Not Codex" })[0];
    // Search reaches the full history rather than the 3-thread fallback.
    expect(group?.recentThreads).toHaveLength(5);
    expect(group?.recentThreads.map((thread) => thread.id)).toEqual(
      group?.threads.map((thread) => thread.id),
    );
  });

  it("targets quick new threads at the group member with the newest thread", () => {
    const laptopEnv = EnvironmentId.make("environment-laptop");
    const desktopEnv = EnvironmentId.make("environment-desktop");
    const repositoryIdentity = {
      canonicalKey: "github.com/MaTriXy/not-codex",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:MaTriXy/not-codex.git",
      },
    };
    const laptopProject = makeProject({
      environmentId: laptopEnv,
      id: ProjectId.make("project-laptop"),
      title: "notcodex",
      repositoryIdentity,
    });
    const desktopProject = makeProject({
      environmentId: desktopEnv,
      id: ProjectId.make("project-desktop"),
      title: "notcodex",
      repositoryIdentity,
    });
    const threads = [
      makeThread({
        environmentId: laptopEnv,
        id: ThreadId.make("thread-laptop"),
        projectId: laptopProject.id,
        title: "Older laptop thread",
        updatedAt: "2026-06-27T00:00:00.000Z",
      }),
      makeThread({
        environmentId: desktopEnv,
        id: ThreadId.make("thread-desktop"),
        projectId: desktopProject.id,
        title: "Newest desktop thread",
        updatedAt: "2026-06-28T00:00:00.000Z",
      }),
    ];

    // Aggregated into one group by repository; the quick new-thread target
    // must follow the newest thread (desktop), not the arbitrary first member.
    const groups = buildGroups([laptopProject, desktopProject], threads);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.projects).toHaveLength(2);
    expect(groups[0]?.newThreadTarget?.environmentId).toBe(desktopEnv);
    expect(groups[0]?.newThreadTarget?.id).toBe(desktopProject.id);
  });
});

describe("mobile thread lifecycle", () => {
  const environmentId = EnvironmentId.make("one");
  const project = makeProject({ environmentId, id: ProjectId.make("p"), title: "Local" });
  const thread = makeThread({
    environmentId,
    projectId: project.id,
    id: ThreadId.make("t"),
    title: "Test",
  });
  const now = new Date(NOW).toISOString();
  const settled = { ...thread, settledOverride: "settled" as const, settledAt: now };
  const snoozed = { ...thread, snoozedAt: now, snoozedUntil: new Date(NOW + 1300).toISOString() };
  const caps = { threadSettlement: true, threadSnooze: true };

  it("restores pins as each wake time passes, even within one minute", () => {
    const later = {
      ...snoozed,
      id: ThreadId.make("later"),
      pinnedAt: now,
      pinOrderKey: "a0",
      snoozedUntil: new Date(NOW + 4000).toISOString(),
    };
    const threads = [later, snoozed];
    expect(nextThreadListTick(threads, NOW)).toBe(NOW + 1300);
    expect(nextThreadListTick(threads, NOW + 1300)).toBe(NOW + 4000);
    expect(nextThreadListTick(threads, NOW + 4000)).toBe(NOW + 60000);
    expect(buildGroups([project], threads).map((g) => [g.title, g.threads])).toEqual([
      ["Snoozed", [snoozed, later]],
    ]);
    expect(
      buildGroups([project], threads, { now: NOW + 4000 }).map((g) => [g.title, g.threads]),
    ).toEqual([
      ["Pinned", [later]],
      ["Local", [snoozed]],
    ]);
  });

  it("keeps blocked work in its project and scopes settlement by environment and search", () => {
    const blocked = { ...settled, id: ThreadId.make("input"), hasPendingUserInput: true };
    const approval = { ...snoozed, id: ThreadId.make("approval"), hasPendingApprovals: true };
    const older = { ...settled, id: ThreadId.make("old"), settledAt: thread.createdAt };
    const threads = [older, blocked, approval, settled, { ...snoozed, archivedAt: now }];
    const groups = buildGroups([project], threads);
    expect(groups.map((g) => g.title)).toEqual(["Local", "Settled"]);
    expect(groups[0]?.threads).toEqual(expect.arrayContaining([blocked, approval]));
    expect(groups[1]?.threads).toEqual([settled, older]);
    expect(groups[1]?.newThreadTarget).toBeNull();
    expect(buildGroups([project], threads, { searchQuery: "settled" })).toEqual([groups[1]]);
    expect(buildGroups([project], threads, { environmentId: EnvironmentId.make("other") })).toEqual(
      [],
    );
  });

  it("keeps queued work visible and ignores malformed or elapsed wake times", () => {
    const queued = { ...settled, settledAt: thread.createdAt, latestUserMessageAt: now };
    const invalid = { ...snoozed, id: ThreadId.make("invalid"), snoozedUntil: "invalid" };
    const expired = { ...snoozed, id: ThreadId.make("expired"), snoozedUntil: now };
    const threads = [queued, invalid, expired];
    expect(buildGroups([project], threads).map((group) => group.title)).toEqual(["Local"]);
    expect(nextThreadListTick(threads, NOW)).toBe(NOW + 60000);
    expect(lifecycleActions({ ...thread, latestUserMessageAt: now }, caps, now)).toEqual([]);
  });

  it("keeps identical thread IDs on separate servers distinct", () => {
    const other = EnvironmentId.make("two");
    const projects = [project, { ...project, environmentId: other, title: "Remote" }];
    const remote = { ...snoozed, environmentId: other };
    const threads = [settled, remote];
    expect(
      buildGroups(projects, threads, { environmentId: other }).flatMap((group) => group.threads),
    ).toEqual([remote]);
    expect(
      buildGroups(projects, threads, { searchQuery: "local" }).flatMap((group) => group.threads),
    ).toEqual([settled]);
  });

  it("limits actions to the connected server and eligible work", () => {
    expect(lifecycleActions(thread, {}, now)).toEqual([]);
    expect(lifecycleActions(thread, caps, now)).toEqual(["settle", "snooze"]);
    expect(lifecycleActions(settled, caps, now)).toEqual(["unsettle"]);
    expect(lifecycleActions(snoozed, caps, now)).toEqual(["settle", "unsnooze"]);
    expect(lifecycleActions({ ...thread, hasPendingApprovals: true }, caps, now)).toEqual([]);
    expect(lifecycleActions({ ...thread, archivedAt: now }, caps, now)).toEqual([]);
    expect(lifecycleActions(thread, { threadSnooze: true }, now)).toEqual(["snooze"]);
  });
});

it("shows a message match only in its source environment", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const projectId = ProjectId.make("p");
  const projects = [local, remote].map((environmentId) =>
    makeProject({ environmentId, id: projectId, title: "Example" }),
  );
  const threads = [local, remote].map((environmentId) =>
    makeThread({ environmentId, projectId, id: ThreadId.make("one"), title: "Test" }),
  );
  const groups = buildGroups(projects, threads, {
    searchQuery: "needle",
    messageHits: new Map([["remote:one", { snippet: "needle" }]]),
  });
  expect(groups.flatMap((group) => group.threads).map((thread) => thread.environmentId)).toEqual([
    remote,
  ]);
});
