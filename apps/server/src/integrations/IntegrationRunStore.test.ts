import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationRun } from "@notcodex/contracts/integrations/runs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as IntegrationRunStore from "./IntegrationRunStore.ts";

const makeRun = (
  id: string,
  changes: Partial<IntegrationRun> = {},
  createdAt = "1970-01-01T00:00:01.000Z",
): IntegrationRun => ({
  id,
  source: "monkey-d-loopy",
  title: id,
  state: "queued",
  projectId: ProjectId.make("project-1"),
  parentRunId: null,
  attempt: 1,
  threadIds: [ThreadId.make("thread-1")],
  output: null,
  failure: null,
  waitingFor: null,
  verification: null,
  timeline: [{ kind: "queued", occurredAt: createdAt }],
  createdAt,
  startedAt: null,
  completedAt: null,
  updatedAt: createdAt,
  ...changes,
});

const layer = IntegrationRunStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
const at = (second: number) => `1970-01-01T00:00:0${second}.000Z`;

it.effect("keeps its migrations apart from the upstream ones, and runs them once", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const upstream = yield* sql`SELECT max(migration_id) AS last FROM effect_sql_migrations`;
    const open = Effect.gen(function* () {
      const store = yield* IntegrationRunStore.IntegrationRunStore;
      return yield* store.insert(makeRun("run"));
    }).pipe(Effect.provide(IntegrationRunStore.layer));
    assert.isTrue(yield* open);
    // The second server finds the table and the row of the first.
    assert.isFalse(yield* open);
    assert.deepStrictEqual(
      yield* sql`SELECT migration_id, name FROM notcodex_integrations_migrations`,
      [{ migration_id: 1, name: "IntegrationRuns" }],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT max(migration_id) AS last FROM effect_sql_migrations`,
      upstream,
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("changes a run only from the expected state, and never after its end", () =>
  Effect.gen(function* () {
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    const queued = makeRun("run");
    yield* store.insert(queued);
    const running = IntegrationRunStore.advanceRun(queued, "started", "running", at(2));
    assert.isTrue(yield* store.update(running, ["queued"]));
    assert.isFalse(yield* store.update(running, ["queued"]));
    const done = IntegrationRunStore.advanceRun(running, "succeeded", "succeeded", at(3), {
      output: "ok",
    });
    assert.isTrue(yield* store.update(done, ["running"]));
    assert.isFalse(yield* store.update({ ...done, state: "running" }, ["succeeded", "running"]));
    assert.deepStrictEqual(yield* store.get("run"), Option.some(done));
    assert.strictEqual(done.completedAt, at(3));
    assert.deepStrictEqual(
      done.timeline.map(({ kind }) => kind),
      ["queued", "started", "succeeded"],
    );
    assert.isTrue(Option.isNone(yield* store.get("missing")));
  }).pipe(Effect.provide(layer)),
);

it.effect("lists newest first in pages, with filters", () =>
  Effect.gen(function* () {
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    yield* store.insert(makeRun("a", {}, at(1)));
    yield* store.insert(makeRun("b", {}, at(2)));
    yield* store.insert(makeRun("c", { state: "running" }, at(2)));
    yield* store.insert(
      makeRun("d", { source: "open-kritt", projectId: ProjectId.make("project-2") }, at(3)),
    );
    const ids = ({ runs }: { readonly runs: ReadonlyArray<IntegrationRun> }) =>
      runs.map(({ id }) => id);

    const first = yield* store.list({ limit: 2 });
    assert.deepStrictEqual(ids(first), ["d", "c"]);
    assert.isNotNull(first.nextCursor);
    const second = yield* store.list({ limit: 2, cursor: first.nextCursor! });
    assert.deepStrictEqual(ids(second), ["b", "a"]);
    assert.isNull(second.nextCursor);

    assert.deepStrictEqual(ids(yield* store.list({ limit: 9, source: "open-kritt" })), ["d"]);
    assert.deepStrictEqual(ids(yield* store.list({ limit: 9, state: "running" })), ["c"]);
    assert.deepStrictEqual(
      ids(yield* store.list({ limit: 9, projectId: ProjectId.make("project-2") })),
      ["d"],
    );
    const active = yield* store.listByState({
      source: "monkey-d-loopy",
      states: ["queued", "running"],
    });
    assert.deepStrictEqual(ids({ runs: active }), ["a", "b", "c"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("deletes old finished runs, but not one with a kept retry", () =>
  Effect.gen(function* () {
    const store = yield* IntegrationRunStore.IntegrationRunStore;
    const finished = { state: "failed", completedAt: at(1) } as const;
    yield* store.insert(makeRun("old", finished));
    yield* store.insert(makeRun("old-retry", { ...finished, parentRunId: "old" }));
    yield* store.insert(makeRun("kept-by-retry", finished));
    yield* store.insert(makeRun("open-retry", { parentRunId: "kept-by-retry" }));
    assert.deepStrictEqual(yield* store.prune, []);
    yield* TestClock.adjust("91 days");
    const pruned = yield* store.prune;
    assert.deepStrictEqual(pruned.map(({ id }) => id).toSorted(), ["old", "old-retry"]);
    const left = yield* store.list({ limit: 9 });
    assert.deepStrictEqual(left.runs.map(({ id }) => id).toSorted(), [
      "kept-by-retry",
      "open-retry",
    ]);
  }).pipe(Effect.provide(layer)),
);
