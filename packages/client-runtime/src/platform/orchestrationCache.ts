import { EnvironmentId, OrchestrationShellSnapshot } from "@notcodex/contracts";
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
