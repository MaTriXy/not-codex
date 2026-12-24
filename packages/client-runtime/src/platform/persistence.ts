import {
  type EnvironmentId,
  type OrchestrationShellSnapshot,
  type OrchestrationThreadDetailSnapshot,
  type ServerConfig,
  type ThreadId,
  type VcsListRefsResult,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type { CachedShellSnapshot, ShellCacheOrigin } from "./orchestrationCache.ts";
import type { ConnectionRegistration } from "../connection/catalog.ts";
import type { ConnectionTarget } from "../connection/model.ts";

export class ConnectionPersistenceError extends Schema.TaggedErrorClass<ConnectionPersistenceError>()(
  "ConnectionPersistenceError",
  {
    operation: Schema.Literals([
      "list-targets",
      "register-connection",
      "remove-connection",
      "load-shell",
      "save-shell",
      "load-thread",
      "save-thread",
      "remove-thread",
      "load-server-config",
      "save-server-config",
      "load-vcs-refs",
      "save-vcs-refs",
      "clear-environment",
    ]),
    message: Schema.String,
  },
) {}

export class ConnectionTargetStore extends Context.Service<
  ConnectionTargetStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<ConnectionTarget>, ConnectionPersistenceError>;
  }
>()("@notcodex/client-runtime/platform/persistence/ConnectionTargetStore") {}

export class ConnectionRegistrationStore extends Context.Service<
  ConnectionRegistrationStore,
  {
    readonly register: (
      registration: ConnectionRegistration,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly remove: (target: ConnectionTarget) => Effect.Effect<void, ConnectionPersistenceError>;
  }
>()("@notcodex/client-runtime/platform/persistence/ConnectionRegistrationStore") {}

export class EnvironmentCacheStore extends Context.Service<
  EnvironmentCacheStore,
  {
    readonly loadShell: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<CachedShellSnapshot>, ConnectionPersistenceError>;
    readonly saveShell: (
      environmentId: EnvironmentId,
      snapshot: OrchestrationShellSnapshot,
      origin?: ShellCacheOrigin,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly loadThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<
      Option.Option<OrchestrationThreadDetailSnapshot>,
      ConnectionPersistenceError
    >;
    readonly saveThread: (
      environmentId: EnvironmentId,
      snapshot: OrchestrationThreadDetailSnapshot,
      /** Background reads may only replace older pages while no reader owns the thread. */
      ifNewer?: () => boolean,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly removeThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /**
     * The last complete server configuration. This deliberately includes provider
     * metadata so offline task creation can still offer the models a user last saw.
     */
    readonly loadServerConfig: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<ServerConfig>, ConnectionPersistenceError>;
    readonly saveServerConfig: (
      environmentId: EnvironmentId,
      config: ServerConfig,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    /**
     * The unfiltered branch list for a workspace. Query-specific lists are not
     * cached because they are incomplete and unsafe to present as a full picker.
     */
    readonly loadVcsRefs: (
      environmentId: EnvironmentId,
      cwd: string,
    ) => Effect.Effect<Option.Option<VcsListRefsResult>, ConnectionPersistenceError>;
    readonly saveVcsRefs: (
      environmentId: EnvironmentId,
      cwd: string,
      refs: VcsListRefsResult,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
    readonly clear: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<void, ConnectionPersistenceError>;
  }
>()("@notcodex/client-runtime/platform/persistence/EnvironmentCacheStore") {}

type Cache = EnvironmentCacheStore["Service"];
type ThreadWriter = (
  environmentId: EnvironmentId,
  snapshot: OrchestrationThreadDetailSnapshot,
  write: { readonly background: boolean; readonly current: () => boolean },
) => Effect.Effect<void, ConnectionPersistenceError>;

// Encoding can yield. A removal, clear, or newer foreground save always
// supersedes a pending encoder. Retain only the entries still writing.
export function makeOrderedEnvironmentCache(
  store: Omit<Cache, "saveThread"> & { saveThread: ThreadWriter },
): Cache {
  const writing = new Map<string, { environmentId: EnvironmentId }>();
  const keyFor = (id: EnvironmentId, threadId: ThreadId) => JSON.stringify([id, threadId]);
  return EnvironmentCacheStore.of({
    ...store,
    saveThread: (environmentId, snapshot, wanted) =>
      Effect.suspend(() => {
        const key = keyFor(environmentId, snapshot.thread.id);
        if (wanted && (writing.has(key) || !wanted())) return Effect.void;
        const entry = { environmentId };
        writing.set(key, entry);
        const active = () => writing.get(key) === entry;
        return store
          .saveThread(environmentId, snapshot, {
            background: !!wanted,
            current: () => active() && (!wanted || wanted()),
          })
          .pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (active()) writing.delete(key);
              }),
            ),
          );
      }),
    removeThread: (environmentId, threadId) =>
      Effect.suspend(() => {
        writing.delete(keyFor(environmentId, threadId));
        return store.removeThread(environmentId, threadId);
      }),
    clear: (environmentId) =>
      Effect.suspend(() => {
        for (const [key, entry] of writing)
          if (entry.environmentId === environmentId) writing.delete(key);
        return store.clear(environmentId);
      }),
  });
}

// A missing or unresponsive cache must not block a live connection. Check the
// embedded identity even when a platform store matched the outer record key.
export function loadCachedServerConfig(
  store: EnvironmentCacheStore["Service"],
  environmentId: EnvironmentId,
) {
  return store.loadServerConfig(environmentId).pipe(
    Effect.map(Option.filter((config) => config.environment.environmentId === environmentId)),
    Effect.catch((error) =>
      Effect.logWarning("Could not load cached server configuration.").pipe(
        Effect.annotateLogs({ environmentId, ...safeErrorLogAttributes(error) }),
        Effect.as(Option.none<ServerConfig>()),
      ),
    ),
    Effect.timeoutOrElse({
      duration: "500 millis",
      orElse: () => Effect.succeed(Option.none<ServerConfig>()),
    }),
  );
}

export class EnvironmentOwnedDataCleanup extends Context.Reference<{
  readonly clear: (environmentId: EnvironmentId) => Effect.Effect<void>;
}>("@notcodex/client-runtime/platform/persistence/EnvironmentOwnedDataCleanup", {
  defaultValue: () => ({
    clear: () => Effect.void,
  }),
}) {}
