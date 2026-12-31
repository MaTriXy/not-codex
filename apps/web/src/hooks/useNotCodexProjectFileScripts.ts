import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import {
  NOT_CODEX_CORE_PROJECT_FILE_NAME,
  type NotCodexProjectFile,
  type NotCodexProjectFileScript,
} from "@notcodex/contracts/notCodexProjectFile";
import { parseNotCodexProjectFile } from "@notcodex/shared/notCodexProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<NotCodexProjectFileScript> = [];

export interface NotCodexProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: NotCodexProjectFile | null;
  scripts: ReadonlyArray<NotCodexProjectFileScript>;
  refresh: () => void;
}

export function useNotCodexProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): NotCodexProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    NOT_CODEX_CORE_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseNotCodexProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
