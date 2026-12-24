import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ServerProviderUpdateError,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdatedPayload,
  type ServerProviderUpdateState,
} from "@notcodex/contracts";
import { compareSemverVersions } from "@notcodex/shared/semver";
import { resolveSpawnCommand } from "@notcodex/shared/shell";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import {
  installationTargetKey,
  providerInstallationLocks,
  sharesInstallation,
} from "./ProviderInstallationLocks.ts";
import type { ProviderInstallationGate } from "./ProviderInstallationGate.ts";
import { ProviderService } from "./Services/ProviderService.ts";
import { ProviderRegistry } from "./Services/ProviderRegistry.ts";
import { makeProviderMaintenanceCommandCoordinator } from "./providerMaintenanceCommandCoordinator.ts";
import {
  automaticUpdateArgs,
  fetchNpmLatestVersion,
  enrichProviderSnapshotWithVersionAdvisory,
} from "./providerMaintenance.ts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
const isServerProviderUpdateError = Schema.is(ServerProviderUpdateError);

const UPDATE_TIMEOUT_MS = 5 * 60_000;
const UPDATE_OUTPUT_MAX_BYTES = 10_000;

export interface ProviderMaintenanceCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface ProviderMaintenanceRunnerShape {
  readonly updateProvider: (
    target:
      | ProviderDriverKind
      | {
          readonly provider: ProviderDriverKind;
          readonly instanceId?: ProviderInstanceId | undefined;
        },
    /** Server-owned scheduling controls. Never decoded from the RPC payload. */
    automatic?: {
      readonly installation: string;
      readonly version: string;
      readonly claim: Effect.Effect<boolean>;
    },
  ) => Effect.Effect<ServerProviderUpdatedPayload, ServerProviderUpdateError>;
}

export class ProviderMaintenanceRunner extends Context.Service<
  ProviderMaintenanceRunner,
  ProviderMaintenanceRunnerShape
>()("notcodex/provider/providerMaintenanceRunner") {}

class ProviderMaintenanceCommandError extends Data.TaggedError("ProviderMaintenanceCommandError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

interface VerifiedProviderRefresh {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly verifiedProviders: ReadonlyArray<ServerProvider>;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const runProviderMaintenanceCommandWithSpawner = Effect.fn("ProviderMaintenanceRunner.runCommand")(
  function* (input: {
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly command: string;
    readonly args: ReadonlyArray<string>;
  }) {
    const collectCommandResult = Effect.fn("ProviderMaintenanceRunner.collectCommandResult")(
      function* () {
        // Resolve the executable for the host platform before spawning. On
        // Windows the update tools are batch shims (e.g. `npm` -> `npm.cmd`),
        // which a bare ChildProcess.spawn cannot launch (spawn npm ENOENT);
        // resolveSpawnCommand finds the real `.cmd` and routes it through the
        // shell. On Linux/macOS (incl. the WSL backend) this is a no-op.
        const resolved = yield* resolveSpawnCommand(input.command, input.args);
        const child = yield* input.spawner
          .spawn(ChildProcess.make(resolved.command, resolved.args, { shell: resolved.shell }))
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderMaintenanceCommandError({
                  message: `Failed to run update command ${input.command}: ${cause.message}`,
                  cause,
                }),
            ),
          );
        yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));

        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            collectUint8StreamText({
              stream: child.stdout,
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            collectUint8StreamText({
              stream: child.stderr,
              maxBytes: UPDATE_OUTPUT_MAX_BYTES,
            }),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderMaintenanceCommandError({
                message: cause instanceof Error ? cause.message : "Update command failed to run.",
                cause,
              }),
          ),
        );

        return {
          stdout: stdout.text,
          stderr: stderr.text,
          exitCode: Number(exitCode),
          timedOut: false,
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
        } satisfies ProviderMaintenanceCommandResult;
      },
    );

    return yield* collectCommandResult().pipe(
      Effect.scoped,
      Effect.timeoutOption(Duration.millis(UPDATE_TIMEOUT_MS)),
      Effect.map((result) =>
        Option.match(result, {
          onSome: (value) => value,
          onNone: () =>
            ({
              stdout: "",
              stderr: "",
              exitCode: null,
              timedOut: true,
              stdoutTruncated: false,
              stderrTruncated: false,
            }) satisfies ProviderMaintenanceCommandResult,
        }),
      ),
    );
  },
);

function trimNullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function commandOutput(result: ProviderMaintenanceCommandResult): string | null {
  const output = trimNullable([result.stderr, result.stdout].filter(Boolean).join("\n\n"));
  if (!output) {
    return null;
  }
  return truncateText(output, UPDATE_OUTPUT_MAX_BYTES);
}

function failureMessage(result: ProviderMaintenanceCommandResult): string {
  if (result.timedOut) {
    return "Update timed out.";
  }
  if (result.exitCode !== null && result.exitCode !== 0) {
    return `Update command exited with code ${result.exitCode}.`;
  }
  return "Update command failed.";
}

function isOutdatedProvider(provider: ServerProvider | undefined): boolean {
  return provider?.versionAdvisory?.status === "behind_latest";
}

function makeUpdateState(input: {
  readonly status: ServerProviderUpdateState["status"];
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly message: string | null;
  readonly output?: string | null;
}): ServerProviderUpdateState {
  return {
    status: input.status,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    message: input.message,
    output: input.output ?? null,
  };
}

export const make = Effect.fn("ProviderMaintenanceRunner.make")(function* (
  gate: ProviderInstallationGate | undefined,
  locks: Pick<typeof providerInstallationLocks, "command" | "replacing" | "hasWork">,
) {
  const providerRegistry = yield* ProviderRegistry;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const httpClient = yield* HttpClient.HttpClient;
  const runMaintenanceCommand = (command: string, args: ReadonlyArray<string>) =>
    runProviderMaintenanceCommandWithSpawner({
      spawner,
      command,
      args,
    });
  const commandCoordinator = yield* makeProviderMaintenanceCommandCoordinator({
    makeAlreadyRunningError: () =>
      new ServerProviderUpdateError({
        provider: ProviderDriverKind.make("unknown"),
        reason: "An update is already running for this provider.",
      }),
  });

  const verifyRefreshedProvider = (
    provider: ProviderDriverKind,
    maintenanceCapabilities: ProviderMaintenanceCapabilities,
    instanceId: ProviderInstanceId,
    affected: readonly ProviderInstanceId[],
  ): Effect.Effect<VerifiedProviderRefresh> =>
    Effect.forEach(affected, (id) => providerRegistry.refreshInstance(id), {
      concurrency: "unbounded",
      discard: true,
    }).pipe(
      Effect.andThen(providerRegistry.getProviders),
      Effect.flatMap((providers) => {
        const refreshedProviders = providers.filter(
          (candidate) => candidate.driver === provider && candidate.instanceId === instanceId,
        );
        if (refreshedProviders.length === 0) {
          return Effect.succeed<VerifiedProviderRefresh>({
            providers,
            verifiedProviders: [],
          });
        }
        return Effect.forEach(
          refreshedProviders,
          (refreshedProvider) =>
            enrichProviderSnapshotWithVersionAdvisory(
              refreshedProvider,
              maintenanceCapabilities,
            ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient)),
          {
            concurrency: "unbounded",
          },
        ).pipe(
          Effect.map(
            (verifiedProviders): VerifiedProviderRefresh => ({
              providers,
              verifiedProviders,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("Provider post-update version verification failed", {
              provider,
              cause: Cause.pretty(cause),
            }).pipe(
              Effect.as<VerifiedProviderRefresh>({
                providers,
                verifiedProviders: refreshedProviders,
              }),
            ),
          ),
        );
      }),
    );

  const updateProvider: ProviderMaintenanceRunnerShape["updateProvider"] = Effect.fn(
    "ProviderMaintenanceRunner.updateProvider",
  )(function* (target, automatic) {
    const provider = typeof target === "string" ? target : target.provider;
    const instanceId =
      typeof target === "string"
        ? defaultInstanceIdForDriver(provider)
        : (target.instanceId ?? defaultInstanceIdForDriver(provider));
    const targetKey = `instance:${instanceId}`;
    const capabilities = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
      instanceId,
      provider,
    );
    const update = capabilities.update;
    if (!update || capabilities.provider !== provider) {
      return yield* new ServerProviderUpdateError({
        provider,
        reason: "This provider does not support one-click updates.",
      });
    }

    const affectedInstances = Effect.gen(function* () {
      const affected = new Set([instanceId]);
      for (const sibling of yield* providerRegistry.getProviders) {
        if (sibling.driver !== provider || sibling.instanceId === instanceId) continue;
        const other = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
          sibling.instanceId,
          provider,
        );
        if (sharesInstallation(capabilities, other)) affected.add(sibling.instanceId);
      }
      return Array.from(affected).sort();
    });

    const setUpdateState = (state: ServerProviderUpdateState | null) =>
      providerRegistry.setProviderMaintenanceActionState({
        instanceId,
        action: "update",
        state,
      });
    const setQueuedState = setUpdateState(
      makeUpdateState({
        status: "queued",
        startedAt: null,
        finishedAt: null,
        message: "Waiting for another provider update to finish.",
      }),
    ).pipe(Effect.asVoid);

    const runProviderUpdate = Effect.fn("ProviderMaintenanceRunner.runProviderUpdate")(
      function* () {
        const finish = (state: ServerProviderUpdateState) =>
          setUpdateState(state).pipe(Effect.map((providers) => ({ providers })));
        const startedAtRef = yield* Ref.make<string | null>(null);

        const runCommandAndVerify = Effect.fn("ProviderMaintenanceRunner.runCommandAndVerify")(
          function* () {
            const startedAt = yield* nowIso;
            yield* Ref.set(startedAtRef, startedAt);
            const markRunning = setUpdateState(
              makeUpdateState({
                status: "running",
                startedAt,
                finishedAt: null,
                message: "Updating provider.",
              }),
            );

            const unchanged = providerRegistry.getProviders.pipe(
              Effect.map((providers) => ({ providers })),
            );
            if (automatic) {
              if (
                installationTargetKey(capabilities) !== automatic.installation ||
                (yield* locks.hasWork())
              )
                return yield* unchanged;
              const fresh = (yield* providerRegistry.refreshInstance(instanceId)).find(
                (p) => p.instanceId === instanceId,
              );
              if (
                !fresh?.enabled ||
                !fresh.installed ||
                fresh.driver !== provider ||
                !fresh.version ||
                compareSemverVersions(fresh.version.replace(/^v/, ""), automatic.version) >= 0 ||
                fresh.versionAdvisory?.latestVersion?.replace(/^v/, "") !== automatic.version ||
                !isOutdatedProvider(fresh)
              )
                return yield* unchanged;
            } else yield* markRunning;
            const affected = yield* affectedInstances;
            const install = Effect.gen(function* () {
              yield* locks.replacing(capabilities);
              const idle = yield* locks
                .hasWork(capabilities)
                .pipe(
                  Effect.repeat({ while: Boolean, schedule: Schedule.spaced("200 millis") }),
                  Effect.timeoutOption("5 seconds"),
                );
              if (automatic && Option.isNone(idle)) return null;
              if (Option.isNone(idle))
                return yield* new ProviderMaintenanceCommandError({
                  message: "Another server is using this provider. Retry when its work is idle.",
                });

              // Recheck settings after the wait. A new sibling could now own this binary.
              const current = yield* providerRegistry.getProviderMaintenanceCapabilitiesForInstance(
                instanceId,
                provider,
              );
              const ids = yield* affectedInstances;
              if (
                current.provider !== provider ||
                current.installPath !== capabilities.installPath ||
                current.update?.lockKey !== update.lockKey ||
                current.update.executable !== update.executable ||
                current.update.args.length !== update.args.length ||
                current.update.args.some((arg, index) => arg !== update.args[index]) ||
                ids.length !== affected.length ||
                ids.some((id, index) => id !== affected[index])
              ) {
                return yield* new ProviderMaintenanceCommandError({
                  message: "Provider settings changed. Retry the update.",
                });
              }
              if (automatic) {
                const args = automaticUpdateArgs(current, automatic.version);
                if (!args || !current.packageName) return null;
                const latest = yield* fetchNpmLatestVersion(current.packageName).pipe(
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                  Effect.timeout("5 seconds"),
                  Effect.orElseSucceed(() => null),
                );
                if (latest?.replace(/^v/, "") !== automatic.version || !(yield* automatic.claim))
                  return null;
                yield* markRunning;
                return yield* runMaintenanceCommand(update.executable, args);
              }
              return yield* runMaintenanceCommand(update.executable, update.args);
            });
            const installed = gate
              ? yield* gate.update(affected, Effect.scoped(install))
              : Option.none<ProviderMaintenanceCommandResult>();
            if (Option.isNone(installed)) {
              if (automatic) return yield* unchanged;
              return yield* new ProviderMaintenanceCommandError({
                message:
                  (provider === "codex" ? "Codex" : "Provider") +
                  " sessions are still in use. Retry the update when they are idle.",
              });
            }
            const result = installed.value;
            if (!result) return yield* unchanged;
            const finishedAt = yield* nowIso;
            if (result.timedOut || result.exitCode !== 0) {
              return yield* finish(
                makeUpdateState({
                  status: "failed",
                  startedAt,
                  finishedAt,
                  message: failureMessage(result),
                  output: commandOutput(result),
                }),
              );
            }

            const { verifiedProviders } = yield* verifyRefreshedProvider(
              provider,
              capabilities,
              instanceId,
              affected,
            );
            const couldNotVerify = verifiedProviders.length === 0;
            const stillOutdated =
              couldNotVerify ||
              verifiedProviders.some((verifiedProvider) => isOutdatedProvider(verifiedProvider));
            return yield* finish(
              makeUpdateState({
                status: stillOutdated ? "unchanged" : "succeeded",
                startedAt,
                finishedAt,
                message: couldNotVerify
                  ? "Update command completed, but Not Codex could not verify the provider version."
                  : stillOutdated
                    ? "Update command completed, but Not Codex still detects an outdated provider version."
                    : "Provider updated.",
                output: commandOutput(result),
              }),
            );
          },
        );

        const recordFailedUpdate = Effect.fn("ProviderMaintenanceRunner.recordFailedUpdate")(
          function* (cause: Cause.Cause<unknown>) {
            const failure = Cause.squash(cause);
            const startedAt = yield* Ref.get(startedAtRef);
            return yield* finish(
              makeUpdateState({
                status: "failed",
                startedAt,
                finishedAt: yield* nowIso,
                message: failure instanceof Error ? failure.message : "Update command failed.",
                output: null,
              }),
            );
          },
        );

        return yield* locks
          .command(update.lockKey)
          .pipe(
            Effect.andThen(runCommandAndVerify()),
            Effect.scoped,
            Effect.catchCause(recordFailedUpdate),
          );
      },
    );

    return yield* commandCoordinator
      .withCommandLock({
        targetKey,
        lockKey: update.lockKey,
        onQueued: automatic ? Effect.void : setQueuedState,
        run: runProviderUpdate(),
      })
      .pipe(
        Effect.mapError((error) =>
          isServerProviderUpdateError(error)
            ? new ServerProviderUpdateError({
                provider,
                reason: error.reason,
              })
            : error,
        ),
      );
  });

  return ProviderMaintenanceRunner.of({
    updateProvider,
  });
});

export const layer = Layer.effect(
  ProviderMaintenanceRunner,
  Effect.flatMap(ProviderService, (service) =>
    make(service.installationGate, providerInstallationLocks),
  ),
);
