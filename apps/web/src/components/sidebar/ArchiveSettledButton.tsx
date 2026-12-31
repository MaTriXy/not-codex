import { resolveOlderSettledScopes } from "@notcodex/client-runtime/state/thread-list";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ArchiveIcon } from "lucide-react";

import type { SidebarThreadSummary } from "~/types";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { useArchiveThreads } from "./useArchiveThreads";

/** Archives the whole Settled section, as far as the project filter shows it. */
export function ArchiveSettledButton(props: {
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly projectNames: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const { archiveAllSettled, isArchivingSettled } = useArchiveThreads();
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={gt`Archive all settled threads`}
          aria-disabled={isArchivingSettled || undefined}
          className="absolute inset-y-1 end-16 inline-flex w-6 cursor-pointer items-center justify-center rounded-md text-(--sidebar-icon-color) opacity-0 outline-none group-hover/section-header:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:opacity-100 pointer-coarse:opacity-100"
          onClick={() =>
            void archiveAllSettled({
              listed: props.threads,
              olderScopes: resolveOlderSettledScopes(props),
              projectNames: props.projectNames,
            })
          }
        >
          {isArchivingSettled ? <Spinner size="sm" /> : <ArchiveIcon className="size-3.5" />}
        </button>
      }
      label={gt`Archive all`}
    />
  );
}
