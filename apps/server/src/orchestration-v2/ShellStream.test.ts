import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationShellStreamItem,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { applyShellDeltas, diffThreadShell } from "./ShellStream.ts";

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

it.effect(
  "sends complete rows on resume, after removal and when an optional property disappears",
  () =>
    Effect.gen(function* () {
      const row = {
        ...stubThread,
        planProgress: { step: "Build", completedSteps: 1, totalSteps: 2 },
      };
      const first = { kind: "thread-upserted", thread: row, sequence: 1 } as const;
      const items: OrchestrationShellStreamItem[] = [
        first,
        { ...first, thread: structuredClone(row), sequence: 2 },
        { ...first, thread: stubThread, sequence: 3 },
        { kind: "thread-removed", threadId: row.id, sequence: 4 },
        { ...first, sequence: 5 },
      ];
      const stream = applyShellDeltas(Stream.fromIterable(items), true);
      const expected = [first, { kind: "cursor", sequence: 2 }, ...items.slice(2)];
      assert.deepEqual(yield* Stream.runCollect(stream), expected);
      assert.deepEqual(yield* Stream.runCollect(stream), expected);
      assert.deepEqual(
        yield* Stream.runCollect(applyShellDeltas(Stream.fromIterable(items))),
        items,
      );
      assert.deepEqual(diffThreadShell(row, { ...row, planProgress: null }), {
        planProgress: null,
      });
      assert.equal(diffThreadShell(row, { ...row, id: ThreadId.make("other") }), null);
    }),
);
it.effect("evicts older baselines without sending a patch for an evicted row", () =>
  Effect.gen(function* () {
    const threads = Array.from({ length: 2049 }, (_, n) => ({
      ...stubThread,
      id: ThreadId.make("thread-" + n),
    }));
    const upsert = { kind: "thread-upserted", sequence: 2, thread: threads[0]! } as const;
    const events: OrchestrationShellStreamItem[] = [
      {
        kind: "snapshot",
        snapshot: { snapshotSequence: 1, threads, projects: [], updatedAt: stubThread.updatedAt },
      },
      upsert,
    ];
    const result = yield* Stream.runCollect(applyShellDeltas(Stream.fromIterable(events), true));
    assert.deepEqual(result[1], upsert);
  }),
);
