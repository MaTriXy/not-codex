// @effect-diagnostics nodeBuiltinImport:off - proper-lockfile shares filesystem leases between local Node server processes.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import type * as Scope from "effect/Scope";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { check, lock } from "proper-lockfile";
import {
  normalizeCommandPath,
  type ProviderMaintenanceCapabilities,
} from "./providerMaintenance.ts";

type Installation = Pick<ProviderMaintenanceCapabilities, "provider" | "installPath" | "update">;

const hash = (key: string) =>
  NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 32);

// Homebrew, pnpm and native installers repoint links to versioned folders.
// Preserve npm's prefix, which may itself name a particular Node version.
export function installationLocation({ installPath }: Installation) {
  if (!installPath) return undefined;
  const path = normalizeCommandPath(installPath);
  if (path.includes("/lib/node_modules/") || path.includes("/npm/node_modules/")) return path;
  return path
    .split("/")
    .map((part) => (/\d+\.\d+/.test(part) ? "*" : part))
    .join("/");
}

export function installationTargetKey(item: Installation) {
  return hash(item.provider + ":" + (installationLocation(item) ?? item.update?.lockKey ?? ""));
}

export function sharesInstallation(a: Installation, b: Installation) {
  if (a.provider !== b.provider) return false;
  const left = installationLocation(a);
  const right = installationLocation(b);
  if (left && right) return left === right;
  return a.update !== null && a.update.lockKey === b.update?.lockKey;
}

class InstallationLockError extends Data.TaggedError("InstallationLockError")<{
  readonly message: string;
  readonly cause?: unknown;
  readonly held: boolean;
}> {}

const stale = 60_000;
const delay = Schedule.spaced("250 millis");

export function makeProviderInstallationLocks(directory: string) {
  const path = (name: string) => NodePath.join(directory, name);
  const prefix = (item: Installation) => "installing-" + hash(item.provider) + "-";
  const marker = (item: Installation) => prefix(item) + hash(installationLocation(item) ?? "");

  // Only acquisition is uninterruptible. Waiting for the next attempt is cancellable.
  const acquire = (name: string, lost?: () => void) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => {
          await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
          const stat = await NodeFSP.lstat(directory);
          if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) {
            throw new Error("Invalid provider update lock directory");
          }
          return lock(path(name), {
            realpath: false,
            stale,
            update: 10_000,
            // A stale lease must not throw from the library's timer and crash the server.
            onCompromised: () => lost?.(),
          });
        },
        catch: (cause) =>
          new InstallationLockError({
            held: (cause as NodeJS.ErrnoException)?.code === "ELOCKED",
            cause,
            message: "Could not lock the provider installation. Retry the update.",
          }),
      }),
      (release) => Effect.promise(() => release().catch(() => undefined)),
    ).pipe(
      Effect.asVoid,
      Effect.retry({ while: (error) => error.held, schedule: delay }),
      Effect.timeoutOrElse({
        duration: "5 minutes",
        orElse: () =>
          new InstallationLockError({
            held: true,
            message: "Another server is still updating this provider. Retry the update later.",
          }),
      }),
    );

  const held = (name: string) =>
    Effect.promise(() => check(path(name), { realpath: false, stale }).catch(() => false));

  const installing = (item: Installation) =>
    Effect.gen(function* () {
      // A missing CLI can mean that an installer already moved the old executable.
      // In that case wait for any location of this driver, including manual aliases.
      if (installationLocation(item)) {
        if (yield* held(marker(item))) return true;
        return yield* held(marker({ provider: item.provider, update: null }));
      }
      const names = yield* Effect.promise(() => NodeFSP.readdir(directory).catch(() => []));
      for (const name of names) {
        if (
          name.startsWith(prefix(item)) &&
          name.endsWith(".lock") &&
          (yield* held(name.slice(0, -5)))
        )
          return true;
      }
      return false;
    });

  const workPrefix = (item: Installation) => "work-" + hash(item.provider) + "-";
  const workKey = (item: Installation) =>
    workPrefix(item) + hash(installationLocation(item) ?? "") + "-";
  const hasWork = (item?: Installation) =>
    Effect.gen(function* () {
      const names = yield* Effect.promise(() =>
        NodeFSP.readdir(directory).catch((error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" ? [] : undefined,
        ),
      );
      if (!names) return true;
      for (const name of names) {
        if (!name.startsWith(item ? workPrefix(item) : "work-") || !name.endsWith(".lock"))
          continue;
        if (
          item &&
          installationLocation(item) &&
          !name.startsWith(workKey(item)) &&
          !name.startsWith(workKey({ provider: item.provider, update: null }))
        )
          continue;
        if (
          yield* Effect.promise(() =>
            check(path(name.slice(0, -5)), { realpath: false, stale }).catch(() => true),
          )
        )
          return true;
      }
      return false;
    });

  const wait = (item: Installation) =>
    installing(item).pipe(Effect.repeat({ while: (busy) => busy, schedule: delay }), Effect.asVoid);

  // A send returns before the native turn does. Keep one renewable lease
  // per active instance until all callers and its background work finish.
  const makeTracker = (server: Scope.Scope) => {
    const active = new Map<string, { users: number; published: Deferred.Deferred<void> }>();
    return (id: string, item: Installation, busy: Effect.Effect<boolean>) =>
      Effect.gen(function* () {
        yield* wait(item);
        const key = workKey(item) + id;
        const entry = yield* Effect.acquireRelease(
          Effect.gen(function* () {
            const published = yield* Deferred.make<void>();
            const existing = active.get(key);
            if (existing) {
              existing.users++;
              return existing;
            }
            const current = { users: 1, published };
            active.set(key, current);
            const untilIdle = Effect.gen(function* () {
              while (true) {
                yield* Effect.sleep("300 millis");
                if (current.users || (yield* busy)) continue;
                // A new reader may have joined during the asynchronous adapter check.
                if (current.users === 0) {
                  active.delete(key);
                  return;
                }
              }
            });
            const publish = Effect.scoped(
              Effect.gen(function* () {
                const lost = yield* Deferred.make<void>();
                yield* acquire(workKey(item) + NodeCrypto.randomUUID(), () =>
                  Deferred.doneUnsafe(lost, Effect.void),
                );
                yield* Deferred.succeed(published, undefined);
                yield* Deferred.await(lost);
              }),
            ).pipe(
              Effect.catch((error) =>
                Effect.logWarning("Could not publish provider work", { error }).pipe(
                  Effect.andThen(Deferred.succeed(published, undefined)),
                  Effect.andThen(Effect.sleep("1 minute")),
                ),
              ),
              Effect.forever,
            );
            yield* Effect.raceFirst(untilIdle, publish).pipe(
              Effect.interruptible,
              Effect.forkIn(server),
            );
            return current;
          }),
          (current) =>
            Effect.sync(() => {
              current.users--;
            }),
        );
        yield* Deferred.await(entry.published);
        // If a writer won between the check and publication, let it finish.
        yield* wait(item);
      });
  };

  return {
    hasWork,
    makeTracker,
    wait,
    // Package managers can share a global store even across different providers.
    command: (key: string) => acquire("manager-" + hash(key)),
    replacing: (item: Installation) => acquire(marker(item)),
  };
}

export const providerInstallationLocks = makeProviderInstallationLocks(
  NodePath.join(NodeOS.tmpdir(), "notcodex-provider-updates-" + (process.getuid?.() ?? "user")),
);
