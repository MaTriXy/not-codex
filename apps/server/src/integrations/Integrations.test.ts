import { assert, it } from "@effect/vitest";
import type { IntegrationDescriptor } from "@notcodex/contracts/integrations/base";
import type { IntegrationRun } from "@notcodex/contracts/integrations/runs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as IntegrationRunStore from "./IntegrationRunStore.ts";
import * as Integrations from "./Integrations.ts";
import * as LoopyRuns from "./loopy/LoopyRuns.ts";
import * as OpenKrittConfiguration from "./openKritt/OpenKrittConfiguration.ts";
import * as OpenKrittScans from "./openKritt/OpenKrittScans.ts";

const run = (source: IntegrationRun["source"]): IntegrationRun => ({
  id: `run-${source}`,
  source,
  title: source,
  state: "waiting",
  projectId: null,
  parentRunId: null,
  attempt: 1,
  threadIds: [],
  output: null,
  failure: null,
  waitingFor: "Go on?",
  verification: null,
  timeline: [],
  createdAt: "1970-01-01T00:00:00.000Z",
  startedAt: null,
  completedAt: null,
  updatedAt: "1970-01-01T00:00:00.000Z",
});

it.effect("sends each request to the integration that owns the run", () =>
  Effect.gen(function* () {
    const integrations = yield* Integrations.Integrations;
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    const { integrations: listed } = yield* integrations.list;
    assert.deepStrictEqual(
      listed.map(({ id, state }) => [id, state]),
      [
        ["monkey-d-loopy", "ready"],
        ["open-kritt", "disabled"],
      ],
    );

    yield* store.insert(run("monkey-d-loopy"));
    assert.deepStrictEqual(yield* integrations.getRun("run-monkey-d-loopy"), {
      run: run("monkey-d-loopy"),
      live: null,
      operations: ["resume"],
    });

    yield* store.insert(run("open-kritt"));
    assert.lengthOf((yield* integrations.listRuns({ limit: 9 })).runs, 2);
    assert.strictEqual((yield* integrations.cancelRun("run-open-kritt")).state, "cancelled");
    assert.strictEqual((yield* integrations.cancelRun("run-monkey-d-loopy")).state, "waiting");
    const missing = yield* Effect.flip(integrations.getRun("missing"));
    assert.strictEqual(missing.code, "not-found");
  }).pipe(
    Effect.provide(
      Integrations.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            IntegrationRunStore.layer,
            // oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- No request goes to Open Kritt here.
            Layer.mock(OpenKrittScans.OpenKrittScans, {
              cancel: (scan) => Effect.succeed({ ...scan, state: "cancelled" as const }),
            }),
            // oxlint-disable-next-line notcodex/no-mock-soup-in-tests -- See above.
            Layer.mock(OpenKrittConfiguration.OpenKrittConfiguration, {
              describe: Effect.succeed<IntegrationDescriptor>({
                id: "open-kritt",
                state: "disabled",
                version: null,
                detail: null,
              }),
            }),
            Layer.succeed(
              LoopyRuns.LoopyRuns,
              LoopyRuns.LoopyRuns.of({
                launch: () => Effect.succeed(run("monkey-d-loopy")),
                detail: () => Effect.succeed({ live: null, operations: ["resume"] }),
                cancel: Effect.succeed,
                resume: Effect.succeed,
                retry: Effect.succeed,
                forget: () => Effect.void,
              }),
            ),
          ),
        ),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);
