import type { ServerTelemetryStatus } from "@notcodex/contracts/server";

/** Whether an administrator named a receiver for telemetry and agent feedback. */
export const hasTelemetryHost = (host: string | undefined): boolean => (host ?? "").trim() !== "";

/**
 * Not Codex runs no telemetry service, so nothing is collected until an administrator names a
 * receiver in `NOT_CODEX_TELEMETRY_HOST`. Until then Settings show that name as the lock.
 */
export function requireTelemetryHost(
  status: ServerTelemetryStatus,
  host: string,
): ServerTelemetryStatus {
  const alreadyOff = status.lockedBy !== undefined && status.effectiveTier === "off";
  if (hasTelemetryHost(host) || alreadyOff) return status;
  return {
    effectiveTier: "off",
    configuredTier: status.configuredTier,
    lockedBy: "environment",
    lockDetail: "NOT_CODEX_TELEMETRY_HOST",
  };
}
