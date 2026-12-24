import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ServerSettingsService } from "../serverSettings.ts";
import { installationTargetKey, providerInstallationLocks } from "./ProviderInstallationLocks.ts";
import { ProviderRegistry } from "./Services/ProviderRegistry.ts";
import { ProviderMaintenanceRunner } from "./providerMaintenanceRunner.ts";
import { automaticUpdateArgs } from "./providerMaintenance.ts";

const day = 86_400_000;

export const sweep = Effect.fn("ProviderAutoUpdate.sweep")(function* (
  machineBusy: Effect.Effect<boolean>,
) {
  const settings = yield* ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* ProviderRegistry;
  const runner = yield* ProviderMaintenanceRunner;
  const eligible = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    if (!current.autoUpdateProviders || !current.enableProviderUpdateChecks) return false;
    const [row] = yield* sql<{ active: number }>`SELECT EXISTS(
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE status IN ('queued','preparing','starting','running','waiting')
    ) AS active`;
    return row?.active === 0 && !(yield* machineBusy);
  }).pipe(Effect.orElseSucceed(() => false));
  if (!(yield* eligible)) return;

  const seen = new Set<string>();
  for (const { instanceId } of yield* registry.refresh()) {
    const next = (yield* registry.getProviders).find((p) => p.instanceId === instanceId);
    const advisory = next?.versionAdvisory;
    const version = advisory?.latestVersion?.replace(/^v/, "");
    if (!next?.enabled || !next.installed || !advisory?.canUpdate || !version) continue;
    const provider = next.driver;
    const capabilities = yield* registry.getProviderMaintenanceCapabilitiesForInstance(
      instanceId,
      provider,
    );
    const installation = installationTargetKey(capabilities);
    if (seen.has(installation)) continue;
    seen.add(installation);
    if (advisory.status !== "behind_latest" || !automaticUpdateArgs(capabilities, version)) {
      yield* sql`DELETE FROM provider_auto_update_releases WHERE installation=${installation}`;
      continue;
    }

    // Restarting the app must not restart the waiting period. A changed
    // release, including a rollback and re-release, starts its own day.
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO provider_auto_update_releases (installation,version,install_at,attempts)
      VALUES (${installation},${version},${now + day},0)
      ON CONFLICT(installation) DO UPDATE SET version=excluded.version,install_at=excluded.install_at,attempts=0
      WHERE version<>excluded.version`;
    const [due] =
      yield* sql`SELECT 1 FROM provider_auto_update_releases WHERE installation=${installation}
      AND version=${version} AND install_at<=${now} AND attempts<2`;
    if (!due) continue;
    if (!(yield* eligible)) return;

    // Only a real install consumes the attempt. Claim it under the package
    // manager lock so a retry, shutdown or competing sweep cannot double-spend it.
    const claim = Effect.gen(function* () {
      if (!(yield* eligible)) return false;
      const at = yield* Clock.currentTimeMillis;
      const rows =
        yield* sql`UPDATE provider_auto_update_releases SET attempts=attempts+1,install_at=${at + day}
        WHERE installation=${installation} AND version=${version} AND install_at<=${at} AND attempts<2
        RETURNING installation`;
      return rows.length === 1;
    }).pipe(Effect.orElseSucceed(() => false));

    yield* runner
      .updateProvider({ provider, instanceId }, { installation, version, claim })
      .pipe(Effect.ignore);
  }
});

export const layer = Layer.effectDiscard(
  Effect.sleep("5 minutes").pipe(
    Effect.andThen(
      sweep(providerInstallationLocks.hasWork()).pipe(
        Effect.catch((cause) => Effect.logWarning("Provider update check failed", { cause })),
        Effect.andThen(Effect.sleep("30 minutes")),
        Effect.forever,
      ),
    ),
    Effect.forkScoped,
  ),
);
