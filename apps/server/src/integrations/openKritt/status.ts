import type { OpenKrittScanStatus } from "@notcodex/contracts/integrations/openKritt";

/** The state of a run whose scan has this status. A paused or slowed scan waits. */
export function runStateOf(
  status: OpenKrittScanStatus,
): "queued" | "running" | "waiting" | "succeeded" | "cancelled" | "failed" {
  switch (status) {
    case "pending":
    case "prewarming_cache":
    case "queued":
      return "queued";
    case "running":
    case "post_processing":
      return "running";
    case "paused":
    case "rate_limited":
      return "waiting";
    case "completed":
      return "succeeded";
    case "stopped":
      return "cancelled";
    case "failed":
      return "failed";
  }
}

/** Every failed look doubles the time to the next one, up to five minutes. */
export const pollDelayMs = (failures: number, intervalMs: number): number =>
  Math.min(300_000, intervalMs * 2 ** Math.min(failures, 16));
