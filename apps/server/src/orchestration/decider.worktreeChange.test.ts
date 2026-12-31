import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationReadModel,
  type OrchestrationSession,
} from "@notcodex/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { decideOrchestrationCommand } from "./decider.ts";

const AT = "2026-01-01T00:00:00.000Z";
const threadId = ThreadId.make("thread-1");

const session = (
  status: OrchestrationSession["status"],
  activeTurnId: string | null = null,
): OrchestrationSession => ({
  threadId,
  status,
  providerName: "codex",
  runtimeMode: "full-access",
  activeTurnId: activeTurnId === null ? null : TurnId.make(activeTurnId),
  lastError: null,
  updatedAt: AT,
});

const readModel = (current: OrchestrationSession | null): OrchestrationReadModel => ({
  snapshotSequence: 0,
  projects: [],
  threads: [
    {
      id: threadId,
      projectId: ProjectId.make("project-1"),
      title: "Thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "topic",
      worktreePath: "/worktree",
      latestTurn: null,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      deletedAt: null,
      messages: [],
      proposedPlans: [],
      activities: [],
      checkpoints: [],
      session: current,
    },
  ],
  updatedAt: AT,
});

const update = (
  current: OrchestrationSession | null,
  patch: { branch?: string; worktreePath?: string | null; title?: string },
) =>
  decideOrchestrationCommand({
    command: {
      type: "thread.meta.update",
      commandId: CommandId.make("update"),
      threadId,
      ...patch,
    },
    readModel: readModel(current),
  });

it.layer(NodeServices.layer)("thread folder changes", (it) => {
  it.effect("rejects another folder while a turn runs", () =>
    Effect.gen(function* () {
      for (const current of [session("running", "turn-1"), session("running")]) {
        for (const worktreePath of [null, "/other"]) {
          const error = yield* Effect.flip(update(current, { worktreePath }));
          expect(error.message).toMatch(/before changing folders/);
        }
      }
    }),
  );

  it.effect("accepts branch and title updates in the same folder during a turn", () =>
    Effect.gen(function* () {
      const current = session("running", "turn-1");
      yield* update(current, { branch: "renamed", worktreePath: "/worktree" });
      yield* update(current, { branch: "renamed" });
      yield* update(current, { title: "Renamed" });
    }),
  );

  it.effect("accepts another folder without a running turn", () =>
    Effect.gen(function* () {
      for (const current of [
        null,
        session("ready"),
        session("stopped"),
        session("error", "turn-1"),
      ]) {
        yield* update(current, { worktreePath: "/other" });
      }
    }),
  );
});
