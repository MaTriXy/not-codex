import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { OrchestrationV2ThreadLaunchInput } from "@notcodex/contracts/orchestrationV2";
import { ProviderInstanceId } from "@notcodex/contracts/providerInstance";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as AgentRuns from "./AgentRuns.ts";

const request: AgentRuns.AgentRunRequest = {
  key: "loopy-1-0-0",
  projectId: ProjectId.make("project-1"),
  title: "Review",
  prompt: "Review the work",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "auto-accept-edits",
};

const agentsWith = (
  launched: Array<OrchestrationV2ThreadLaunchInput>,
  threads: Partial<ThreadManagement.ThreadManagementService["Service"]> = {},
) =>
  AgentRuns.layer.pipe(
    Layer.provide(
      Layer.merge(
        // oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- Only the exact calls to these two large upstream services are under test.
        Layer.mock(ThreadLaunch.ThreadLaunchService, {
          launch: (input) =>
            Effect.sync(() => {
              launched.push(input);
              const run = { id: "run-1", userMessageId: input.initialMessage?.messageId };
              return { projection: { runs: [run] } } as never;
            }),
          prepareRun: () => Effect.void as never,
        }),
        // oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- See above.
        Layer.mock(ThreadManagement.ThreadManagementService, threads),
      ),
    ),
  );

it.effect("starts the same work under the same ids, so that a repeated start is one thread", () => {
  const launched: Array<OrchestrationV2ThreadLaunchInput> = [];
  return Effect.gen(function* () {
    const agents = yield* AgentRuns.AgentRuns;
    const first = yield* agents.start(request);
    assert.deepStrictEqual(yield* agents.start(request), first);
    assert.deepStrictEqual(launched[0], launched[1]);
    assert.strictEqual(first.threadId, "integration-loopy-1-0-0");
    const other = yield* agents.start({ ...request, key: "loopy-1-0-1" });
    assert.notStrictEqual(other.threadId, first.threadId);
    assert.deepStrictEqual(launched[0]?.workspaceStrategy, { type: "root" });
    const workspace = { type: "worktree", baseRef: "abc", branch: "fix" } as const;
    yield* agents.start({ ...request, key: "loopy-1-0-2", workspace });
    assert.deepStrictEqual(launched.at(-1)?.workspaceStrategy, workspace);
  }).pipe(Effect.provide(agentsWith(launched)));
});

it.effect("reports what the provider said when an agent fails", () =>
  Effect.gen(function* () {
    const agents = yield* AgentRuns.AgentRuns;
    const run = yield* agents.start(request);
    const error = yield* Effect.flip(agents.follow(run, { timeout: Duration.minutes(1) }));
    assert.strictEqual(error.outcome, "failed");
    assert.strictEqual(error.message, "The agent failed: Usage limit reached");
  }).pipe(
    Effect.provide(
      agentsWith([], {
        waitForThread: () =>
          Effect.succeed({ timedOut: false, run: { id: "run-1", status: "failed" } } as never),
        getThreadRecords: () =>
          Effect.succeed({
            turnItems: [{ type: "error", failure: { message: "Usage limit reached" } }],
          } as never),
      }),
    ),
  ),
);

it.effect("waits past each slice, and ends at its own timeout", () => {
  let waits = 0;
  return Effect.gen(function* () {
    const agents = yield* AgentRuns.AgentRuns;
    const run = yield* agents.start(request);
    const following = yield* agents
      .follow(run, { timeout: Duration.minutes(25) })
      .pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust(Duration.minutes(25));
    assert.strictEqual((yield* Fiber.join(following)).outcome, "timed-out");
    assert.strictEqual(waits, 3);
  }).pipe(
    Effect.provide(
      agentsWith([], {
        waitForThread: ({ timeoutMs }) =>
          Effect.sync(() => void (waits += 1)).pipe(
            Effect.andThen(Effect.sleep(timeoutMs ?? 0)),
            Effect.as({ timedOut: true, run: null } as never),
          ),
      }),
    ),
  );
});

it.effect("has nothing to stop in a thread that is gone", () =>
  Effect.gen(function* () {
    const agents = yield* AgentRuns.AgentRuns;
    yield* agents.stop({ threadId: ThreadId.make("gone") }, "test");
  }).pipe(Effect.provide(agentsWith([], { getThreadShell: () => Effect.succeed(null) }))),
);
