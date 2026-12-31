import type {
  OpenKrittComparisonReason,
  OpenKrittConclusion,
} from "@notcodex/contracts/integrations/openKritt";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Two scans are compared in plain functions.
import * as NodeCrypto from "node:crypto";

type FindingLike = {
  readonly type: string;
  readonly location: { readonly path: string };
};

function normalizedPath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/").toLowerCase();
}

function normalizedType(value: unknown): string {
  return typeof value === "string"
    ? value
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, "-")
    : "";
}

export function fingerprintFinding(finding: FindingLike): string {
  // Lines move when code above them changes, and a model writes the root problem in new words. With
  // either of them here, a problem that is still there could look fixed.
  const stable = [normalizedType(finding.type), normalizedPath(finding.location.path)].join(
    "\u0000",
  );
  return NodeCrypto.createHash("sha256").update(stable).digest("hex");
}

/**
 * What the later scan says about the findings of the earlier one. A finding that is gone counts as
 * fixed only when the code changed, the settings did not, and the later scan found something, which
 * shows that it worked.
 */
export function compareFindings<T extends FindingLike>(
  prior: ReadonlyArray<T>,
  current: ReadonlyArray<T>,
  options: { readonly sameSource: boolean; readonly sameConfiguration: boolean },
): {
  readonly stillPresent: ReadonlyArray<T>;
  readonly disappeared: ReadonlyArray<T>;
  readonly conclusion: OpenKrittConclusion;
  readonly reason: OpenKrittComparisonReason | null;
} {
  const byFingerprint = (findings: ReadonlyArray<T>) =>
    new Map(findings.map((finding) => [fingerprintFinding(finding), finding]));
  const before = byFingerprint(prior);
  const after = byFingerprint(current);
  const stillPresent = [...after].flatMap(([print, finding]) =>
    before.has(print) ? [finding] : [],
  );
  const disappeared = [...before].flatMap(([print, finding]) =>
    after.has(print) ? [] : [finding],
  );
  const result = (conclusion: OpenKrittConclusion, reason: OpenKrittComparisonReason | null) => ({
    stillPresent,
    disappeared,
    conclusion,
    reason,
  });
  if (!options.sameConfiguration) return result("uncertain", "configuration-changed");
  if (stillPresent.length > 0) return result("still-present", null);
  if (disappeared.length === 0) return result("uncertain", "nothing-to-compare");
  if (options.sameSource) return result("not-reproduced", "same-source");
  if (current.length === 0) return result("not-reproduced", "nothing-found");
  return result("fixed", null);
}

/** Scripts and skills are sets, so their order does not make another configuration. */
export function sameConfiguration(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).sort().join(",")}]`;
    if (value !== null && typeof value === "object") {
      return `{${Object.entries(value)
        .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
        .sort()
        .join(",")}}`;
    }
    return JSON.stringify(value ?? null);
  };
  return canonical(left) === canonical(right);
}
