import { resolveOlderSettledScopes } from "@notcodex/client-runtime/state/thread-list";
import { filterSearchableThreads } from "@notcodex/client-runtime/state/thread-search";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ArchiveIcon } from "lucide-react";
import { useState } from "react";

import { readVisibleThreadShells } from "~/state/entities";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";
import { listArchivableSettled } from "./threadArchive.logic";
import { useArchiveThreads } from "./useArchiveThreads";

const readSettledThreads = () =>
  listArchivableSettled(filterSearchableThreads(readVisibleThreadShells()));

/** The sidebar's "Archive all" for every project, or null while nothing is settled. */
export function useArchiveSettledPaletteItem(
  environmentIds: ReadonlyArray<EnvironmentId>,
): CommandPaletteActionItem | null {
  const gt = useGT();
  const { archiveAllSettled } = useArchiveThreads();
  const [hasSettled] = useState(() => readSettledThreads().length > 0);
  if (!hasSettled) return null;
  return {
    kind: "action",
    value: "action:archive-settled",
    searchTerms: ["archive all", "settled", "done", "clean up", "tidy"],
    title: gt`Archive all settled threads`,
    icon: <ArchiveIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      // Not awaited: the palette closes first and leaves the screen to the question.
      void archiveAllSettled({
        listed: readSettledThreads(),
        olderScopes: resolveOlderSettledScopes({ environmentIds, scopedProjectKeys: null }),
        projectNames: [],
      });
    },
  };
}
