import type {
  OpenKrittComparison,
  OpenKrittComparisonReason,
  OpenKrittConclusion,
  OpenKrittFinding,
  OpenKrittHealth,
  OpenKrittScan,
  OpenKrittScanStatus,
  OpenKrittSeverity,
} from "@notcodex/contracts/integrations/openKritt";
import { msg, type Msg } from "gt-react";

type BadgeVariant = "outline" | "info" | "warning" | "success" | "error";
interface Shown {
  readonly label: string | Msg;
  readonly badge: BadgeVariant;
}

export const HEALTH: Readonly<Record<OpenKrittHealth, Shown>> = {
  disabled: { label: msg({ context: "state of a connection" })`Off`, badge: "outline" },
  connecting: { label: msg({ context: "state of a connection" })`Connecting`, badge: "info" },
  healthy: { label: msg({ context: "state of a connection" })`Connected`, badge: "success" },
  unreachable: { label: msg({ context: "state of a connection" })`No answer`, badge: "error" },
  unauthorized: { label: msg({ context: "state of a connection" })`Token refused`, badge: "error" },
  "protocol-error": {
    label: msg({ context: "state of a connection" })`Unknown answer`,
    badge: "error",
  },
};

export const SEVERITIES: Readonly<Record<OpenKrittSeverity, Shown>> = {
  critical: { label: msg({ context: "severity of a security problem" })`Critical`, badge: "error" },
  high: { label: msg({ context: "severity of a security problem" })`High`, badge: "error" },
  medium: { label: msg({ context: "severity of a security problem" })`Medium`, badge: "warning" },
  low: { label: msg({ context: "severity of a security problem" })`Low`, badge: "info" },
  info: { label: msg({ context: "severity of a security problem" })`Info`, badge: "outline" },
  unknown: { label: msg({ context: "severity of a security problem" })`Unrated`, badge: "outline" },
};

const SCAN_STATUSES: Readonly<Record<OpenKrittScanStatus, Shown>> = {
  pending: { label: msg({ context: "state of a security scan" })`Queued`, badge: "outline" },
  prewarming_cache: {
    label: msg({ context: "state of a security scan" })`Preparing`,
    badge: "info",
  },
  queued: { label: msg({ context: "state of a security scan" })`Queued`, badge: "outline" },
  running: { label: msg({ context: "state of a security scan" })`Scanning`, badge: "info" },
  post_processing: {
    label: msg({ context: "state of a security scan" })`Rating findings`,
    badge: "info",
  },
  paused: { label: msg({ context: "state of a security scan" })`Paused`, badge: "warning" },
  rate_limited: {
    label: msg({ context: "state of a security scan" })`Rate limited`,
    badge: "warning",
  },
  completed: { label: msg({ context: "state of a security scan" })`Done`, badge: "success" },
  stopped: { label: msg({ context: "state of a security scan" })`Stopped`, badge: "outline" },
  failed: { label: msg({ context: "state of a security scan" })`Failed`, badge: "error" },
};

/** The run knows the end, also when Open Kritt never confirmed the scan. */
export function scanStatus(scan: Pick<OpenKrittScan, "state" | "status" | "resolution">): Shown {
  if (scan.state === "failed") return SCAN_STATUSES.failed;
  if (scan.state === "cancelled") return SCAN_STATUSES.stopped;
  if (scan.status !== null) return SCAN_STATUSES[scan.status];
  return scan.resolution === "policy-required"
    ? { label: msg({ context: "state of a security scan" })`Needs a choice`, badge: "warning" }
    : { label: msg({ context: "state of a security scan" })`Not confirmed`, badge: "warning" };
}

export const CONCLUSIONS: Readonly<Record<OpenKrittConclusion, Shown>> = {
  "still-present": {
    label: msg({ context: "result of a second security scan" })`Still there`,
    badge: "error",
  },
  "not-reproduced": {
    label: msg({ context: "result of a second security scan" })`Not found again`,
    badge: "warning",
  },
  uncertain: {
    label: msg({ context: "result of a second security scan" })`Not clear`,
    badge: "warning",
  },
  fixed: {
    label: msg({ context: "result of a second security scan" })`Looks fixed`,
    badge: "success",
  },
};

const REASONS: Readonly<Record<OpenKrittComparisonReason, string | Msg>> = {
  "scans-incomplete": msg("The findings of both scans are not complete yet."),
  "source-unknown": msg("The code of one scan is not known."),
  "configuration-changed": msg(
    "The two scans had different settings, so a missing finding proves nothing.",
  ),
  "nothing-to-compare": msg("The earlier scan found nothing."),
  "nothing-found": msg(
    "The second scan found nothing at all. It can have missed the problems, so check the fix yourself.",
  ),
  "same-source": msg("Both scans looked at the same code, so nothing was fixed."),
};
export const comparisonReason = ({
  conclusion,
  reason,
}: Pick<OpenKrittComparison, "conclusion" | "reason">): string | Msg | null => {
  if (reason !== null) return REASONS[reason];
  if (conclusion === "fixed") {
    return msg("The code changed and the earlier problems were not found again.");
  }
  return null;
};

export const locationText = ({ path, line }: Pick<OpenKrittFinding["location"], "path" | "line">) =>
  line === null ? path : `${path}:${line}`;

export interface SecuritySearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly scan?: string | undefined;
  readonly finding?: string | undefined;
  /** The form for a new scan is open. With `scan`, the new one repeats that scan. */
  readonly new?: true | undefined;
}

export const readSecuritySearch = (raw: Record<string, unknown>): SecuritySearch => {
  const text = (value: unknown) => {
    // The router reads an id with only digits as a number.
    const id = typeof value === "number" ? String(value) : value;
    return typeof id === "string" && id.trim() !== "" && id.length <= 256 ? id : undefined;
  };
  // Always set, so that a bad value in the address does not fall through from the raw search.
  return {
    env: text(raw.env),
    project: text(raw.project),
    scan: text(raw.scan),
    finding: text(raw.finding),
    new: raw.new === true ? true : undefined,
  };
};
