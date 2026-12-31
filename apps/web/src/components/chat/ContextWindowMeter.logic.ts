import type { ProviderInstanceId } from "@notcodex/contracts";
import type { ProviderInstanceEntry } from "../../providerInstances";

export {
  hasDismissedResumeCompaction,
  resumeCompactionAvailableAtMs,
  shouldOfferResumeCompaction,
} from "@notcodex/shared/claudeCompaction";

export function hasAvailableClaudeCompactionProvider(input: {
  readonly providers: ReadonlyArray<ProviderInstanceEntry>;
  readonly instanceId: ProviderInstanceId | null;
  readonly lockedInstanceId: ProviderInstanceId | null;
}): boolean {
  const claudeProviders = input.providers.filter(
    (provider) => provider.driverKind === "claudeAgent",
  );
  const lockedContinuationGroupKey = input.lockedInstanceId
    ? claudeProviders.find((provider) => provider.instanceId === input.lockedInstanceId)
        ?.continuationGroupKey
    : undefined;
  const compatibleProviders = lockedContinuationGroupKey
    ? claudeProviders.filter(
        (provider) => provider.continuationGroupKey === lockedContinuationGroupKey,
      )
    : claudeProviders;

  const requestedProvider = input.instanceId
    ? compatibleProviders.find((provider) => provider.instanceId === input.instanceId)
    : undefined;
  if (requestedProvider?.enabled && requestedProvider.isAvailable) {
    return true;
  }
  return compatibleProviders.some((provider) => provider.enabled && provider.isAvailable);
}

export type ContextUsageTone = "normal" | "warning" | "critical";

export function contextUsageTone(usedPercentage: number): ContextUsageTone {
  if (usedPercentage >= 90) return "critical";
  if (usedPercentage >= 80) return "warning";
  return "normal";
}

export function formatContextWindowCompactionMessage(
  providerDisplayName: string | null | undefined,
  autoCompactThreshold?: number | null,
): string {
  if (typeof autoCompactThreshold === "number" && autoCompactThreshold > 0) {
    return `Compacts automatically at ${autoCompactThreshold.toLocaleString("en-US")} tokens.`;
  }
  return providerDisplayName
    ? `${providerDisplayName} automatically compacts its context when needed.`
    : "Context compacts automatically when needed.";
}
