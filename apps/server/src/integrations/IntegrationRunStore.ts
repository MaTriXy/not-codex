import {
  IntegrationListRunsInput,
  IntegrationRun,
  isFinishedIntegrationRun,
  type IntegrationListRunsResult,
  type IntegrationRunEventKind,
  type IntegrationRunState,
} from "@notcodex/contracts/integrations/runs";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { runOwnMigrations } from "./ownMigrations.ts";

export class IntegrationRunStoreError extends Schema.TaggedError<IntegrationRunStoreError>()(
  "IntegrationRunStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not ${this.operation} integration runs.`;
  }
}

const RETENTION = { days: 90 } as const;
const MAX_EVENTS = 100;

const createRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE notcodex_integration_runs (
      run_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      state TEXT NOT NULL,
      project_id TEXT,
      parent_run_id TEXT,
      run_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX notcodex_integration_runs_newest
    ON notcodex_integration_runs (created_at DESC, run_id DESC)
  `;
  yield* sql`
    CREATE INDEX notcodex_integration_runs_by_state
    ON notcodex_integration_runs (source, state, created_at)
  `;
  yield* sql`
    CREATE INDEX notcodex_integration_runs_by_parent
    ON notcodex_integration_runs (parent_run_id) WHERE parent_run_id IS NOT NULL
  `;
});

/** Adds one line to the timeline and moves the run to `state`. */
export const advanceRun = (
  run: IntegrationRun,
  kind: IntegrationRunEventKind,
  state: IntegrationRunState,
  at: string,
  changes: Partial<IntegrationRun> = {},
): IntegrationRun => ({
  ...run,
  ...changes,
  state,
  timeline: [...run.timeline, { kind, occurredAt: at }].slice(-MAX_EVENTS),
  completedAt: isFinishedIntegrationRun({ state }) ? at : null,
  updatedAt: at,
});

/** The stored runs of every integration. */
export class IntegrationRunStore extends Context.Service<
  IntegrationRunStore,
  {
    /** False when a run with this id exists already. */
    readonly insert: (run: IntegrationRun) => Effect.Effect<boolean, IntegrationRunStoreError>;
    readonly get: (
      id: string,
    ) => Effect.Effect<Option.Option<IntegrationRun>, IntegrationRunStoreError>;
    /** Newest first. */
    readonly list: (
      input: IntegrationListRunsInput,
    ) => Effect.Effect<IntegrationListRunsResult, IntegrationRunStoreError>;
    /** Every run of one integration in these states, oldest first, so that no run starves. */
    readonly listByState: (input: {
      readonly source: IntegrationRun["source"];
      readonly states: ReadonlyArray<IntegrationRunState>;
      readonly limit?: number;
    }) => Effect.Effect<ReadonlyArray<IntegrationRun>, IntegrationRunStoreError>;
    /** Writes the run only while its stored state is one of `from`. A finished run never changes. */
    readonly update: (
      run: IntegrationRun,
      from: ReadonlyArray<IntegrationRunState>,
    ) => Effect.Effect<boolean, IntegrationRunStoreError>;
    /** Deletes runs that finished 90 days ago, and returns them. Keeps a run that has a kept retry. */
    readonly prune: Effect.Effect<ReadonlyArray<IntegrationRun>, IntegrationRunStoreError>;
  }
>()("notcodex/integrations/IntegrationRunStore") {}

const Row = Schema.Struct({ run: Schema.fromJsonString(IntegrationRun) });
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));
const encodeRun = Schema.encodeEffect(Schema.fromJsonString(IntegrationRun));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runOwnMigrations({
    table: "notcodex_integrations_migrations",
    migrations: [[1, "IntegrationRuns", createRuns]],
  });

  const failed = (operation: string) =>
    Effect.mapError((cause: unknown) => new IntegrationRunStoreError({ operation, cause }));

  const findRun = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Row,
    execute: (id) =>
      sql`SELECT run_json AS run FROM notcodex_integration_runs WHERE run_id = ${id}`,
  });
  const findPage = SqlSchema.findAll({
    Request: IntegrationListRunsInput,
    Result: Row,
    execute: ({ source, state, projectId, cursor, limit }) => sql`
      SELECT run_json AS run FROM notcodex_integration_runs
      WHERE ${sql.and([
        sql`1 = 1`,
        ...(source === undefined ? [] : [sql`source = ${source}`]),
        ...(state === undefined ? [] : [sql`state = ${state}`]),
        ...(projectId === undefined ? [] : [sql`project_id = ${projectId}`]),
        ...(cursor === undefined
          ? []
          : [sql`(created_at, run_id) < (${cursor.createdAt}, ${cursor.id})`]),
      ])}
      ORDER BY created_at DESC, run_id DESC LIMIT ${(limit ?? 50) + 1}
    `,
  });
  return IntegrationRunStore.of({
    insert: Effect.fn("IntegrationRunStore.insert")(function* (run) {
      const rows = yield* sql`
        INSERT INTO notcodex_integration_runs
          (run_id, source, state, project_id, parent_run_id, run_json, created_at, completed_at)
        VALUES (${run.id}, ${run.source}, ${run.state}, ${run.projectId}, ${run.parentRunId},
          ${yield* encodeRun(run)}, ${run.createdAt}, ${run.completedAt})
        ON CONFLICT (run_id) DO NOTHING RETURNING run_id
      `;
      return rows.length === 1;
    }, failed("add to")),
    get: Effect.fn("IntegrationRunStore.get")((id) =>
      findRun(id).pipe(Effect.map(Option.map(({ run }) => run)), failed("read")),
    ),
    list: Effect.fn("IntegrationRunStore.list")(function* (input) {
      const rows = yield* findPage(input);
      const runs = rows.slice(0, input.limit).map(({ run }) => run);
      const last = rows.length > input.limit ? runs.at(-1) : undefined;
      return {
        runs,
        nextCursor: last === undefined ? null : { createdAt: last.createdAt, id: last.id },
      };
    }, failed("list")),
    listByState: Effect.fn("IntegrationRunStore.listByState")(function* (input) {
      if (input.states.length === 0) return [];
      const rows = yield* sql`
        SELECT run_json AS run FROM notcodex_integration_runs
        WHERE source = ${input.source} AND state IN ${sql.in(input.states)}
        ORDER BY created_at, run_id LIMIT ${input.limit ?? -1}
      `;
      return (yield* decodeRows(rows)).map(({ run }) => run);
    }, failed("list")),
    update: Effect.fn("IntegrationRunStore.update")(function* (run, from) {
      const open = from.filter((state) => !isFinishedIntegrationRun({ state }));
      if (open.length === 0) return false;
      const rows = yield* sql`
        UPDATE notcodex_integration_runs
        SET state = ${run.state}, project_id = ${run.projectId}, run_json = ${yield* encodeRun(run)},
          completed_at = ${run.completedAt}
        WHERE run_id = ${run.id} AND state IN ${sql.in(open)} RETURNING run_id
      `;
      return rows.length === 1;
    }, failed("update")),
    prune: Effect.gen(function* () {
      const before = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, RETENTION));
      const pruned: Array<IntegrationRun> = [];
      while (true) {
        const rows = yield* sql`
          DELETE FROM notcodex_integration_runs
          WHERE completed_at < ${before} AND NOT EXISTS (
            SELECT 1 FROM notcodex_integration_runs AS retry
            WHERE retry.parent_run_id = notcodex_integration_runs.run_id
          )
          RETURNING run_json AS run
        `;
        if (rows.length === 0) return pruned;
        pruned.push(...(yield* decodeRows(rows)).map(({ run }) => run));
      }
    }).pipe(failed("prune"), Effect.withSpan("IntegrationRunStore.prune")),
  });
});

export const layer = Layer.effect(IntegrationRunStore, make);
