import type { EnvironmentId } from "@notcodex/contracts";
import type { AtomCommandResult } from "@notcodex/client-runtime/state/runtime";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@notcodex/client-runtime/state/runtime";

type RefreshProvidersTarget = {
  readonly environmentId: EnvironmentId;
  readonly input: Record<never, never>;
};

/** Deduplicates taps while the server refresh command is still running. */
export function createProviderCatalogRefreshRunner<Result>(
  refreshProviders: (target: RefreshProvidersTarget) => Promise<Result>,
) {
  const pending = new Map<EnvironmentId, Promise<Result>>();

  return (environmentId: EnvironmentId): Promise<Result> => {
    const existing = pending.get(environmentId);
    if (existing) return existing;
    const request = refreshProviders({ environmentId, input: {} }).finally(() => {
      pending.delete(environmentId);
    });
    pending.set(environmentId, request);
    return request;
  };
}

export function providerCatalogRefreshError(
  result: AtomCommandResult<unknown, unknown>,
): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : "Provider discovery failed.";
}
