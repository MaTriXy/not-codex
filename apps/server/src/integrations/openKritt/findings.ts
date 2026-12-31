import type { OpenKrittFinding } from "@notcodex/contracts/integrations/openKritt";
import { normalizeOpenKrittServerUrl } from "./url.ts";
import type { OpenKrittDecodedFinding } from "./schemas.ts";
import { stripOpenKrittControlCharacters } from "./text.ts";

const MAX_EVIDENCE_CHARS = 16_000;

export function sanitizeOpenKrittEvidenceText(value: string): string {
  return stripOpenKrittControlCharacters(value).slice(0, MAX_EVIDENCE_CHARS);
}

/** The code that a scan looked at. Open Kritt does not repeat it on each finding. */
export interface OpenKrittFindingSource {
  readonly commitSha: string | null;
  readonly snapshotId: string | null;
}

const clean = sanitizeOpenKrittEvidenceText;
const cleanOrNull = (value: string | null) => (value === null ? null : clean(value));

export function toOpenKrittFinding(
  finding: OpenKrittDecodedFinding,
  source: OpenKrittFindingSource,
): OpenKrittFinding {
  return {
    id: finding.id,
    scanId: finding.scanId,
    severity: finding.severity,
    rank: finding.rank,
    // The contract trims names, and a name that trims to nothing does not decode.
    type: clean(finding.type).trim() || "unclassified",
    summary: clean(finding.summary),
    explanation: clean(finding.explanation),
    location: { ...finding.location, path: clean(finding.location.path).trim() },
    triggerFlow: finding.triggerFlow.map(clean),
    maliciousInput: cleanOrNull(finding.maliciousInput),
    exploitability: finding.exploitability,
    maliciousActor: cleanOrNull(finding.maliciousActor)?.trim() ?? null,
    canonical: finding.canonical,
    duplicateOf: finding.duplicateOf,
    rootBug: cleanOrNull(finding.rootBug)?.trim() ?? null,
    triage: finding.triage,
    source: { commitSha: source.commitSha, snapshotId: source.snapshotId },
    ...(finding.cwe === null ? {} : { cwe: finding.cwe.trim() }),
    ...(finding.cvss === null ? {} : { cvss: finding.cvss }),
  };
}

/** The page of a scan in Open Kritt. A finding has its own page below it. */
export function scanPageUrl(serverUrl: string, scanId: string): string {
  return `${normalizeOpenKrittServerUrl(serverUrl)}/scans/${encodeURIComponent(scanId)}`;
}
