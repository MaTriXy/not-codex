import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Stream from "effect/Stream";
import type { ExecutionEnvironmentDescriptor } from "@notcodex/contracts";

export interface EventLog {
  readonly databaseMigration?: number;
  readonly id: string;
  readonly holds: (id: string, sequence: number) => boolean;
}

// Capture the high-water mark before this engine accepts commands. A restored
// database can reuse sequence numbers, even beyond the previous head.
export const startEventLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Read the applied schema after migrations, including newer compatible
  // migrations that a previous server may have installed.
  const [migration] = yield* sql<{
    head: number | null;
  }>`SELECT max(migration_id) AS head FROM effect_sql_migrations`;
  const runs = yield* Effect.gen(function* () {
    yield* sql`INSERT INTO orchestration_v2_event_log_runs (id, started_after)
      SELECT lower(hex(randomblob(16))), coalesce(max(sequence), 0) FROM orchestration_events`;
    yield* sql`DELETE FROM orchestration_v2_event_log_runs WHERE rowid <= (
      SELECT rowid FROM orchestration_v2_event_log_runs ORDER BY rowid DESC LIMIT 1 OFFSET 1000
    )`;
    return yield* sql<{ id: string; startedAfter: number }>`
      SELECT id, started_after AS startedAfter FROM orchestration_v2_event_log_runs ORDER BY rowid`;
  }).pipe(sql.withTransaction);
  const ends = new Map(
    runs.map((run, index) => [run.id, runs[index + 1]?.startedAfter ?? Infinity]),
  );
  return {
    id: runs.at(-1)!.id,
    ...(migration?.head == null ? {} : { databaseMigration: migration.head }),
    holds: (id, sequence) => sequence <= (ends.get(id) ?? -1),
  } satisfies EventLog;
});

// Discovery and the authenticated config must describe the same database.
// Clients use the first answer only to plan work while the socket opens.
export function withEventLogDescriptor(descriptor: ExecutionEnvironmentDescriptor, log?: EventLog) {
  const databaseMigration = log?.databaseMigration;
  return databaseMigration === undefined ? descriptor : { ...descriptor, databaseMigration };
}

interface ResumeOptions {
  readonly eventLogId?: string;
  readonly requestCompletionMarker?: boolean;
  readonly afterSequence?: number;
}

export function canReplay(log: EventLog | undefined, input: ResumeOptions): boolean {
  if (input.afterSequence === undefined) return false;
  // Old clients cannot identify their snapshot. New clients with an untagged
  // cache must replace it once before resuming by sequence.
  if (input.eventLogId === undefined) return !input.requestCompletionMarker;
  return log?.holds(input.eventLogId, input.afterSequence) === true;
}

export function logIdentity(log?: EventLog) {
  return log ? { eventLogId: log.id } : {};
}

// A replay may be empty. Never commit its identity until every replayed
// item has been applied, including when the live subscription is idle.
export function synchronizedStream<A, B, E, R>(
  initial: Stream.Stream<A>,
  live: Stream.Stream<B, E, R>,
  log: EventLog | undefined,
  input: ResumeOptions,
  sequence: number,
) {
  const marker =
    log && input.requestCompletionMarker
      ? Stream.make({ kind: "synchronized" as const, eventLogId: log.id, sequence })
      : Stream.empty;
  return Stream.concat(Stream.concat(initial, marker), live);
}
