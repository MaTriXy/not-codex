import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  OrchestrationShellStreamItem,
  OrchestrationShellWireSnapshot,
  type OrchestrationShellSnapshot,
} from "./index.ts";

const baseSnapshot: OrchestrationShellSnapshot = {
  snapshotSequence: 0,
  projects: [],
  threads: [],
  updatedAt: "2026-04-01T00:00:00.000Z",
};

const stubProject = {
  id: ProjectId.make("project-1"),
  title: "Test Project",
  workspaceRoot: "/workspace/test",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
} as const;

const stubThread = {
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Test Thread",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  branch: null,
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  latestUserMessageAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  session: null,
} as const;

const snapshot = {
  ...baseSnapshot,
  projects: [stubProject],
  threads: Array.from({ length: 100 }, (_, index) => ({
    ...stubThread,
    id: ThreadId.make(`thread-${index}`),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex-personal"),
      model: "same-model-name",
    },
    ...(index === 0
      ? {
          runtimeMode: "approval-required" as const,
          interactionMode: "plan" as const,
          settledOverride: "active" as const,
          updatedAt: "2026-04-02T00:00:00.000Z",
          branch: "main",
          pinnedAt: baseSnapshot.updatedAt,
          snoozedAt: null,
          backgroundLiveness: "monitoring" as const,
          planProgress: { step: "Ship", completedSteps: 1, totalSteps: 2 },
          unsettledAt: baseSnapshot.updatedAt,
          hasPendingApprovals: true,
        }
      : { archivedAt: baseSnapshot.updatedAt }),
  })),
} satisfies OrchestrationShellSnapshot;

const plain = Schema.toCodecJson(OrchestrationShellWireSnapshot);
const stream = Schema.toCodecJson(OrchestrationShellStreamItem);
const encode = Schema.encodeSync(plain);
const decode = Schema.decodeUnknownSync(plain);
const encodeItem = Schema.encodeSync(stream);
const decodeItem = Schema.decodeUnknownSync(stream);
const stringify = Schema.encodeSync(Schema.UnknownFromJsonString);
const flags = { compactShell: true, idTable: true } as const;

describe("negotiated shell encoding", () => {
  it("keeps full rows for legacy requests", () => {
    expect(encode(snapshot)).toStrictEqual(snapshot);
    expect(decode(snapshot)).toStrictEqual(snapshot);
  });
  it.each([flags, { compactShell: true } as const, { idTable: true } as const])(
    "round trips active and archived rows through bare and streaming snapshots with %o",
    (options) => {
      const encoded = encode({ ...snapshot, ...options });
      expect(encoded).not.toHaveProperty("idTable");
      expect(decode(encoded)).toStrictEqual(snapshot);
      const item = { kind: "snapshot", snapshot } as const;
      expect(decodeItem(encodeItem({ ...item, ...options }))).toStrictEqual(item);
    },
  );
  it("reduces a repetitive 100-row response and keeps string references scoped to a single snapshot", () => {
    const encoded = encode({ ...snapshot, ...flags });
    expect(encoded).toMatchObject({ ids: [stubProject.id, "codex-personal", "same-model-name"] });
    expect(stringify(encoded).length).toBeLessThan(stringify(encode(snapshot)).length * 0.6);
    expect(encode({ ...baseSnapshot, ...flags })).toStrictEqual({
      snapshotSequence: 0,
      updatedAt: baseSnapshot.updatedAt,
      compactShell: true,
    });
    expect(decode(encode({ ...baseSnapshot, ...flags }))).toStrictEqual(baseSnapshot);
  });
  it("rebuilds single upserts and leaves sparse rows sparse", () => {
    const thread = { kind: "thread-upserted", sequence: 1, thread: stubThread } as const;
    const project = { kind: "project-upserted", sequence: 2, project: stubProject } as const;
    const patch = {
      kind: "thread.patched",
      sequence: 3,
      threadId: stubThread.id,
      patch: { title: "Renamed", pinnedAt: null },
    } as const;
    expect(decodeItem(encodeItem({ ...thread, compactShell: true }))).toStrictEqual(thread);
    expect(decodeItem(encodeItem({ ...project, compactShell: true }))).toStrictEqual(project);
    expect(decodeItem(encodeItem(patch))).toStrictEqual(patch);
  });
  it.each([-1, 0.5, 1])("rejects invalid references at %s", (projectId) => {
    expect(() =>
      decode({ ...baseSnapshot, ids: ["project-1"], threads: [{ ...stubThread, projectId }] }),
    ).toThrow();
  });
});
