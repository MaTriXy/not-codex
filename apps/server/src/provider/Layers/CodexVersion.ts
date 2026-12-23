import { parseSemver } from "@notcodex/shared/semver";

export function supportsCodexVersion(userAgent: string, minimumMinor: number) {
  const version = parseSemver(/\/(\S+)/u.exec(userAgent)?.[1] ?? "");
  return !!version && (version.major > 0 || version.minor >= minimumMinor);
}
