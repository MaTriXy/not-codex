import { ThreadId } from "@notcodex/contracts/baseSchemas";
import { INTEGRATIONS_WS_METHODS } from "@notcodex/contracts/integrations/rpc";
import type { IntegrationRun, IntegrationRunDetail } from "@notcodex/contracts/integrations/runs";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";
// The route loads the page lazily; importing it here keeps its first transform out of the test's timeout.
import "./IntegrationRunsPage";

// oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- The socket is the only fake layer, as in the other tests that open the whole app.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const at = "2026-12-01T10:00:00.000Z";
const run: IntegrationRun = {
  id: "loopy-1",
  source: "monkey-d-loopy",
  title: "Review loop",
  state: "running",
  projectId: null,
  parentRunId: null,
  attempt: 1,
  threadIds: [ThreadId.make("step-1")],
  output: null,
  failure: null,
  waitingFor: null,
  verification: { score: 85, engineVersion: "0.8.0", warningCount: 0 },
  timeline: [{ kind: "queued", occurredAt: at }],
  createdAt: at,
  startedAt: at,
  completedAt: null,
  updatedAt: at,
};

/** A server with these runs. `calls` holds what the page asked it to change. */
function serveRuns(...initial: ReadonlyArray<IntegrationRunDetail>) {
  const details = new Map(initial.map((detail) => [detail.run.id, detail]));
  const calls: Array<string> = [];
  const change = (method: string, next: (id: string) => IntegrationRunDetail) =>
    answerRpc(method, (input) =>
      Effect.sync(() => {
        const { id } = input as { readonly id: string };
        const detail = next(id);
        calls.push(`${method} ${id}`);
        details.set(detail.run.id, detail);
        return { run: detail.run };
      }),
    );
  const changed = (id: string, changes: Partial<IntegrationRun>): IntegrationRunDetail => ({
    run: { ...run, ...details.get(id)?.run, ...changes },
    live: null,
    operations: [],
  });
  const stack = new DisposableStack();
  stack.use(installFakeEnvironment([]));
  stack.use(
    answerRpc(INTEGRATIONS_WS_METHODS.listRuns, () =>
      Effect.sync(() => ({
        runs: [...details.values()].map((detail) => detail.run),
        nextCursor: null,
      })),
    ),
  );
  stack.use(
    answerRpc(INTEGRATIONS_WS_METHODS.getRun, (input) =>
      Effect.sync(() => details.get((input as { readonly id: string }).id)),
    ),
  );
  stack.use(change(INTEGRATIONS_WS_METHODS.cancelRun, (id) => changed(id, { state: "cancelled" })));
  stack.use(change(INTEGRATIONS_WS_METHODS.resumeRun, (id) => changed(id, { state: "running" })));
  stack.use(
    change(INTEGRATIONS_WS_METHODS.retryRun, (id) =>
      changed(id, { id: "loopy-2", title: "Second try", state: "running", parentRunId: id }),
    ),
  );
  return { calls, [Symbol.dispose]: () => stack.dispose() };
}
// The client keeps what it read, so each test has a run of its own.
const receipt = (id: string) => `/integration-runs?env=${ENVIRONMENT_ID}&run=${id}`;

it("opens a run from the list, and stops it only after a confirmation", async () => {
  using server = serveRuns({
    run,
    live: {
      agentCallsStarted: 2,
      agentCallsCompleted: 1,
      activeThreadId: ThreadId.make("step-1"),
      needsAnswer: true,
      wakesAt: null,
    },
    operations: ["cancel"],
  });
  await using _app = await openApp("/integration-runs");
  await userEvent.click(page.getByRole("link", { name: /Review loop/ }));
  await expect.element(page.getByText("Agent steps finished: 1 of 2 started")).toBeVisible();
  await expect.element(page.getByText(/The agent asks you something/)).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Stop run" }));
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  expect(server.calls).toEqual([]);

  await userEvent.click(page.getByRole("button", { name: "Stop run" }));
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  await expect.element(page.getByRole("button", { name: "Stop run" })).not.toBeInTheDocument();
  expect(server.calls).toEqual([`${INTEGRATIONS_WS_METHODS.cancelRun} loopy-1`]);
});

it("continues an interrupted run, and does not call its text a result", async () => {
  using server = serveRuns({
    run: { ...run, id: "loopy-interrupted", state: "interrupted", output: "Step one is done" },
    live: null,
    operations: ["resume", "cancel"],
  });
  await using _app = await openApp(receipt("loopy-interrupted"));
  await expect
    .element(page.getByText(/The server stopped while this run was active/))
    .toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Last answer" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Continue", exact: true }));
  await expect
    .poll(() => server.calls)
    .toEqual([`${INTEGRATIONS_WS_METHODS.resumeRun} loopy-interrupted`]);
});

it("shows what a waiting run asks next to its approval", async () => {
  using _server = serveRuns({
    run: { ...run, id: "loopy-waiting", state: "waiting", waitingFor: "Is the plan right?" },
    live: null,
    operations: ["resume", "cancel"],
  });
  await using _app = await openApp(receipt("loopy-waiting"));
  await expect.element(page.getByText("Is the plan right?")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Approve and continue" })).toBeEnabled();
});

it("opens the new run after Run again", async () => {
  using _server = serveRuns({
    run: { ...run, id: "loopy-failed", state: "failed", failure: "The step took too long." },
    live: null,
    operations: ["retry"],
  });
  await using app = await openApp(receipt("loopy-failed"));
  await expect.element(page.getByText("The step took too long.")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Run again" }));
  await userEvent.click(page.getByRole("button", { name: "Confirm" }));
  await expect.element(page.getByRole("heading", { name: "Second try" })).toBeVisible();
  expect(app.router.state.location.search).toMatchObject({ run: "loopy-2" });
});
