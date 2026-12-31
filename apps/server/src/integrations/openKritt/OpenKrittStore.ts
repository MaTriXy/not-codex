import { ProjectId, ThreadId } from "@notcodex/contracts/baseSchemas";
import {
  OpenKrittFinding,
  OpenKrittScan,
  OpenKrittSettings,
} from "@notcodex/contracts/integrations/openKritt";
import { IntegrationRunId } from "@notcodex/contracts/integrations/runs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { runOwnMigrations } from "../ownMigrations.ts";

export class OpenKrittStoreError extends Schema.TaggedError<OpenKrittStoreError>()(
  "OpenKrittStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not ${this.operation}.`;
  }
}

const createTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE notcodex_open_kritt_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings_json TEXT NOT NULL
    )
  `;
  // The state of a scan is in its integration run. This row adds what only Open Kritt has.
  yield* sql`
    CREATE TABLE notcodex_open_kritt_scans (
      run_id TEXT PRIMARY KEY,
      scan_json TEXT NOT NULL,
      findings_json TEXT
    )
  `;
  yield* sql`
    CREATE TABLE notcodex_open_kritt_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      manifest_digest TEXT NOT NULL,
      run_id TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE notcodex_open_kritt_fixes (
      thread_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      finding_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX notcodex_open_kritt_fixes_by_run ON notcodex_open_kritt_fixes (run_id, created_at)
  `;
});

/** What the server keeps about a scan, next to its integration run. */
export const StoredScan = Schema.Struct({
  ...OpenKrittScan.mapFields(
    ({ runId, projectId, scanId, resolution, fieldErrors, source, configuration }) => ({
      runId,
      projectId,
      scanId,
      resolution,
      fieldErrors,
      source,
      configuration,
    }),
  ).fields,
  ...OpenKrittScan.mapFields(({ status, progress, findingCount, duplicateCount }) => ({
    status,
    progress,
    findingCount,
    duplicateCount,
  })).fields,
  requestId: Schema.String,
  /** The Open Kritt that has this scan. Its ids mean nothing to another one. */
  serverUrl: Schema.String,
  /** Names the text of the severity ranker that was sent, to compare two scans. */
  rankerDigest: Schema.String,
  /** Names the exact files that were scanned. */
  contentDigest: Schema.String,
  /** The stored findings were read after the scan ended, so nothing is missing. */
  findingsComplete: Schema.Boolean,
});
export type StoredScan = typeof StoredScan.Type;

const Snapshot = Schema.Struct({
  snapshotId: Schema.String,
  projectId: ProjectId,
  manifestDigest: Schema.String,
  runId: Schema.NullOr(IntegrationRunId),
  createdAt: Schema.String,
});
export type StoredSnapshot = typeof Snapshot.Type;

const Fix = Schema.Struct({ findingId: Schema.String, threadId: ThreadId });

const SettingsJson = Schema.fromJsonString(OpenKrittSettings);
const ScanJson = Schema.fromJsonString(StoredScan);
const FindingsJson = Schema.fromJsonString(Schema.Array(OpenKrittFinding));
const decodeSettings = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: SettingsJson })),
);
const decodeScans = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ value: ScanJson })));
const decodeFindings = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.NullOr(FindingsJson) })),
);
const decodeSnapshots = Schema.decodeUnknownEffect(Schema.Array(Snapshot));
const decodeFixes = Schema.decodeUnknownEffect(Schema.Array(Fix));
const encodeSettings = Schema.encodeEffect(SettingsJson);
const encodeScan = Schema.encodeEffect(ScanJson);
const encodeFindings = Schema.encodeEffect(FindingsJson);
const DEFAULTS = Schema.decodeSync(OpenKrittSettings)({});

/** The settings, scans, findings and snapshots of Open Kritt. It holds no access token. */
export class OpenKrittStore extends Context.Service<
  OpenKrittStore,
  {
    /** One at a time: starting a scan, and changes that a scan must not cross. */
    readonly exclusive: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly settings: Effect.Effect<OpenKrittSettings, OpenKrittStoreError>;
    readonly saveSettings: (
      settings: OpenKrittSettings,
    ) => Effect.Effect<void, OpenKrittStoreError>;
    readonly scan: (runId: string) => Effect.Effect<Option.Option<StoredScan>, OpenKrittStoreError>;
    readonly scans: (
      runIds: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<StoredScan>, OpenKrittStoreError>;
    readonly saveScan: (scan: StoredScan) => Effect.Effect<void, OpenKrittStoreError>;
    /** Nothing when the findings of this scan were never read. */
    readonly findings: (
      runId: string,
    ) => Effect.Effect<Option.Option<ReadonlyArray<OpenKrittFinding>>, OpenKrittStoreError>;
    readonly saveFindings: (
      runId: string,
      findings: ReadonlyArray<OpenKrittFinding>,
    ) => Effect.Effect<void, OpenKrittStoreError>;
    readonly fixes: (
      runId: string,
    ) => Effect.Effect<ReadonlyArray<typeof Fix.Type>, OpenKrittStoreError>;
    readonly addFix: (
      fix: typeof Fix.Type & { readonly runId: string; readonly createdAt: string },
    ) => Effect.Effect<void, OpenKrittStoreError>;
    readonly snapshots: Effect.Effect<ReadonlyArray<StoredSnapshot>, OpenKrittStoreError>;
    readonly addSnapshot: (snapshot: StoredSnapshot) => Effect.Effect<void, OpenKrittStoreError>;
    /** False when another scan has the snapshot already. */
    readonly attachSnapshot: (
      snapshotId: string,
      runId: string,
    ) => Effect.Effect<boolean, OpenKrittStoreError>;
    readonly removeSnapshot: (snapshotId: string) => Effect.Effect<void, OpenKrittStoreError>;
    readonly forget: (runIds: ReadonlyArray<string>) => Effect.Effect<void, OpenKrittStoreError>;
  }
>()("notcodex/integrations/openKritt/OpenKrittStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runOwnMigrations({
    table: "notcodex_open_kritt_migrations",
    migrations: [[1, "OpenKritt", createTables]],
  });
  const failed = (operation: string) =>
    Effect.mapError((cause: unknown) => new OpenKrittStoreError({ operation, cause }));

  const lock = yield* Semaphore.make(1);
  return OpenKrittStore.of({
    exclusive: lock.withPermit,
    settings: sql`SELECT settings_json AS value FROM notcodex_open_kritt_settings`.pipe(
      Effect.flatMap(decodeSettings),
      Effect.map((rows) => rows[0]?.value ?? DEFAULTS),
      failed("read the settings of Open Kritt"),
      Effect.withSpan("OpenKrittStore.settings"),
    ),
    saveSettings: Effect.fn("OpenKrittStore.saveSettings")(function* (settings) {
      yield* sql`
        INSERT INTO notcodex_open_kritt_settings (id, settings_json)
        VALUES (1, ${yield* encodeSettings(settings)})
        ON CONFLICT (id) DO UPDATE SET settings_json = excluded.settings_json
      `;
    }, failed("save the settings of Open Kritt")),
    scan: Effect.fn("OpenKrittStore.scan")(function* (runId) {
      const rows = yield* sql`
        SELECT scan_json AS value FROM notcodex_open_kritt_scans WHERE run_id = ${runId}
      `;
      return Option.map(
        Option.fromUndefinedOr((yield* decodeScans(rows))[0]),
        ({ value }) => value,
      );
    }, failed("read the scan")),
    scans: Effect.fn("OpenKrittStore.scans")(function* (runIds) {
      if (runIds.length === 0) return [];
      const rows = yield* sql`
        SELECT scan_json AS value FROM notcodex_open_kritt_scans WHERE run_id IN ${sql.in(runIds)}
      `;
      return (yield* decodeScans(rows)).map(({ value }) => value);
    }, failed("read the scans")),
    saveScan: Effect.fn("OpenKrittStore.saveScan")(function* (scan) {
      yield* sql`
        INSERT INTO notcodex_open_kritt_scans (run_id, scan_json)
        VALUES (${scan.runId}, ${yield* encodeScan(scan)})
        ON CONFLICT (run_id) DO UPDATE SET scan_json = excluded.scan_json
      `;
    }, failed("save the scan")),
    findings: Effect.fn("OpenKrittStore.findings")(function* (runId) {
      const rows = yield* sql`
        SELECT findings_json AS value FROM notcodex_open_kritt_scans WHERE run_id = ${runId}
      `;
      return Option.fromNullishOr((yield* decodeFindings(rows))[0]?.value);
    }, failed("read the findings")),
    saveFindings: Effect.fn("OpenKrittStore.saveFindings")(function* (runId, findings) {
      const value = yield* encodeFindings(findings);
      yield* sql`
        UPDATE notcodex_open_kritt_scans SET findings_json = ${value}
        WHERE run_id = ${runId} AND findings_json IS NOT ${value}
      `;
    }, failed("save the findings")),
    fixes: Effect.fn("OpenKrittStore.fixes")(function* (runId) {
      const rows = yield* sql`
        SELECT finding_id AS findingId, thread_id AS threadId FROM notcodex_open_kritt_fixes
        WHERE run_id = ${runId} ORDER BY created_at DESC, thread_id
      `;
      return yield* decodeFixes(rows);
    }, failed("read the fixes")),
    addFix: Effect.fn("OpenKrittStore.addFix")(function* (fix) {
      yield* sql`
        INSERT INTO notcodex_open_kritt_fixes (thread_id, run_id, finding_id, created_at)
        VALUES (${fix.threadId}, ${fix.runId}, ${fix.findingId}, ${fix.createdAt})
        ON CONFLICT (thread_id) DO NOTHING
      `;
    }, failed("save the fix")),
    snapshots: sql`
      SELECT snapshot_id AS snapshotId, project_id AS projectId, manifest_digest AS manifestDigest,
        run_id AS runId, created_at AS createdAt
      FROM notcodex_open_kritt_snapshots ORDER BY created_at
    `.pipe(
      Effect.flatMap(decodeSnapshots),
      failed("read the snapshots"),
      Effect.withSpan("OpenKrittStore.snapshots"),
    ),
    addSnapshot: Effect.fn("OpenKrittStore.addSnapshot")(function* (snapshot) {
      yield* sql`
        INSERT INTO notcodex_open_kritt_snapshots
          (snapshot_id, project_id, manifest_digest, run_id, created_at)
        VALUES (${snapshot.snapshotId}, ${snapshot.projectId}, ${snapshot.manifestDigest},
          ${snapshot.runId}, ${snapshot.createdAt})
      `;
    }, failed("save the snapshot")),
    attachSnapshot: Effect.fn("OpenKrittStore.attachSnapshot")(function* (snapshotId, runId) {
      const rows = yield* sql`
        UPDATE notcodex_open_kritt_snapshots SET run_id = ${runId}
        WHERE snapshot_id = ${snapshotId} AND (run_id IS NULL OR run_id = ${runId})
        RETURNING snapshot_id
      `;
      return rows.length === 1;
    }, failed("use the snapshot")),
    removeSnapshot: Effect.fn("OpenKrittStore.removeSnapshot")(function* (snapshotId) {
      yield* sql`DELETE FROM notcodex_open_kritt_snapshots WHERE snapshot_id = ${snapshotId}`;
    }, failed("remove the snapshot")),
    forget: Effect.fn("OpenKrittStore.forget")(function* (runIds) {
      if (runIds.length === 0) return;
      yield* sql`DELETE FROM notcodex_open_kritt_fixes WHERE run_id IN ${sql.in(runIds)}`;
      yield* sql`DELETE FROM notcodex_open_kritt_scans WHERE run_id IN ${sql.in(runIds)}`;
    }, failed("delete old scans")),
  });
});

export const layer = Layer.effect(OpenKrittStore, make);
