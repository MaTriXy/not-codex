import {
  EnvironmentId,
  OrchestrationShellSnapshot,
  OrchestrationThreadDetailSnapshot,
  ThreadId,
} from "@notcodex/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// V1 snapshots without an origin are still useful offline. Only a complete
// server snapshot can establish an origin. A replay never renews its age.
export const SHELL_SNAPSHOT_CACHE_SCHEMA_VERSION = 1;
export const ShellCacheOrigin = Schema.Struct({
  serverVersion: Schema.String,
  databaseMigration: Schema.Int,
  snapshotAt: Schema.Int,
});
export type ShellCacheOrigin = typeof ShellCacheOrigin.Type;
export type CachedShellSnapshot = OrchestrationShellSnapshot & {
  readonly origin?: ShellCacheOrigin;
};

const StoredShellSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(SHELL_SNAPSHOT_CACHE_SCHEMA_VERSION),
  environmentId: EnvironmentId,
  snapshot: OrchestrationShellSnapshot,
  origin: Schema.optionalKey(ShellCacheOrigin),
});
const StoredShellSnapshotJson = Schema.fromJsonString(StoredShellSnapshot);
export const decodeStoredShellSnapshot = Schema.decodeUnknownEffect(StoredShellSnapshotJson);
export const encodeStoredShellSnapshot = Schema.encodeEffect(StoredShellSnapshotJson);
export function cachedShellForEnvironment(
  stored: typeof StoredShellSnapshot.Type,
  environmentId: EnvironmentId,
): Option.Option<CachedShellSnapshot> {
  if (stored.environmentId !== environmentId) return Option.none();
  return Option.some(
    stored.origin ? { ...stored.snapshot, origin: stored.origin } : stored.snapshot,
  );
}

export const THREAD_SNAPSHOT_CACHE_SCHEMA_VERSION = 3;
const StoredThreadSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(THREAD_SNAPSHOT_CACHE_SCHEMA_VERSION),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  snapshot: OrchestrationThreadDetailSnapshot,
});
const StoredThreadSnapshotJson = Schema.fromJsonString(StoredThreadSnapshot);
export const decodeStoredThreadSnapshot = Schema.decodeUnknownEffect(StoredThreadSnapshotJson);
export const encodeStoredThreadSnapshot = Schema.encodeEffect(StoredThreadSnapshotJson);

// Both stores encode this header before the thread body. Avoid decoding an entire
// conversation on the UI thread or comparing cursors from different event logs.
// Leave unknown layouts to the foreground reader.
export function canSaveIdlePage(
  raw: unknown,
  environmentId: EnvironmentId,
  snapshot: OrchestrationThreadDetailSnapshot,
) {
  if (!snapshot.eventLogId) return false;
  if (raw === undefined) return true;
  if (typeof raw !== "string") return false;
  const header = `{"schemaVersion":${THREAD_SNAPSHOT_CACHE_SCHEMA_VERSION},"environmentId":${JSON.stringify(environmentId)},"threadId":${JSON.stringify(snapshot.thread.id)},"snapshot":{"eventLogId":${JSON.stringify(snapshot.eventLogId)},"snapshotSequence":`;
  if (!raw.startsWith(header)) return false;
  const sequence = /^(\d+),/.exec(raw.slice(header.length, header.length + 18));
  return sequence !== null && Number(sequence[1]) < snapshot.snapshotSequence;
}
