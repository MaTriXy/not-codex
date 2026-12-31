import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

const run = Migrator.make({});

/**
 * Migrates tables of our own. Upstream numbers its migrations in `effect_sql_migrations`, so an id of
 * ours there would collide with the next import. Each integration names a history table of its own
 * for the same reason: two of them can then add migrations at the same time.
 */
export const runOwnMigrations = (options: {
  readonly table: `notcodex_${string}_migrations`;
  readonly migrations: ReadonlyArray<
    readonly [
      id: number,
      name: string,
      migrate: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>,
    ]
  >;
}) =>
  run({
    table: options.table,
    loader: Effect.succeed(
      options.migrations.map(([id, name, migrate]) => [id, name, Effect.succeed(migrate)] as const),
    ),
  });
