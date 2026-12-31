import type { ProviderUpdateCandidate } from "@notcodex/client-runtime/provider-update-all";
import { PROVIDER_DISPLAY_NAMES } from "@notcodex/contracts/model";
import { T, useGT } from "gt-react";
import type { ReactElement } from "react";

import { providerUpdateKey, useProviderUpdateDismissals } from "../providerUpdateDismissal";
import { useProviderUpdates } from "../ProviderUpdatesAction";
import { Button } from "../ui/button";

interface ProviderUpdateChoice {
  readonly key: string;
  readonly name: string;
  readonly currentVersions: ReadonlyArray<string>;
  readonly latestVersion: string;
}

/** One row per provider and new version, also when several machines get it. */
export function providerUpdateChoices(
  machines: ReadonlyArray<{ readonly candidates: ReadonlyArray<ProviderUpdateCandidate> }>,
): ReadonlyArray<ProviderUpdateChoice> {
  const choices = new Map<string, ProviderUpdateChoice>();
  for (const candidate of machines.flatMap(({ candidates }) => candidates)) {
    const key = providerUpdateKey(candidate);
    const known = choices.get(key)?.currentVersions ?? [];
    const current = candidate.versionAdvisory.currentVersion ?? candidate.version;
    choices.set(key, {
      key,
      name: PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver,
      currentVersions: current === null || known.includes(current) ? known : [...known, current],
      latestVersion: candidate.versionAdvisory.latestVersion,
    });
  }
  return [...choices.values()];
}

/** The provider updates with their versions, Later and Skip, or null when there are none. */
export function useProviderUpdateChoices(): ReactElement | null {
  const choices = providerUpdateChoices(useProviderUpdates().machines);
  return choices.length === 0 ? null : <ProviderUpdateChoiceList choices={choices} />;
}

export function ProviderUpdateChoiceList({
  choices,
}: {
  readonly choices: ReadonlyArray<ProviderUpdateChoice>;
}) {
  const gt = useGT();
  const { hiddenKeys, skippedKeys, putOff, skip, restore } = useProviderUpdateDismissals();
  return (
    <section aria-label={gt`Provider versions`} className="text-sm">
      <ul className="divide-y divide-border/50">
        {choices.map(({ key, name, currentVersions, latestVersion }) => (
          <li key={key} className="flex min-h-9 flex-wrap items-center gap-x-3 py-1">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {name}{" "}
              <span className="font-mono text-muted-foreground text-xs">
                {currentVersions.length > 0 ? `${currentVersions.join(", ")} → ` : null}
                <span className="text-foreground">{latestVersion}</span>
              </span>
            </span>
            {hiddenKeys.has(key) ? (
              <span className="flex items-center gap-2 text-muted-foreground text-xs">
                <span>
                  {skippedKeys.includes(key) ? <T>Version skipped</T> : <T>Back in one day</T>}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Offer ${{ provider: name }} ${{ version: latestVersion }} again`}
                  onClick={() => restore(key)}
                >
                  <T>Undo</T>
                </Button>
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Later: ${{ provider: name }} ${{ version: latestVersion }}`}
                  onClick={() => putOff(key)}
                >
                  <T context="put off an update">Later</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Skip this version: ${{ provider: name }} ${{ version: latestVersion }}`}
                  onClick={() => skip(key)}
                >
                  <T>Skip this version</T>
                </Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
