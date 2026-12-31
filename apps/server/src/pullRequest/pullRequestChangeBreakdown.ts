import type { PullRequestChangeBreakdown } from "@notcodex/contracts/pullRequest";
import { summarizeChangedFiles } from "@notcodex/shared/changedFileKind";
import type { ProviderFileStats } from "@notcodex/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
