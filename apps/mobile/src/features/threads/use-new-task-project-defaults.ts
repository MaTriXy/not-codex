import { resolveFilesystemReadAccess } from "@notcodex/client-runtime/state/filesystem";
import { isScratchProject } from "@notcodex/client-runtime/state/projects";
import type { EnvironmentProject } from "@notcodex/client-runtime/state/shell";
import type { ProjectReadFileResult } from "@notcodex/contracts/project";
import { DEFAULT_SERVER_SETTINGS } from "@notcodex/contracts/settings";
import { NOT_CODEX_CORE_PROJECT_FILE_NAME } from "@notcodex/contracts/notCodexProjectFile";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@notcodex/shared/projectSettings";
import { parseNotCodexProjectFile } from "@notcodex/shared/notCodexProjectFile";

import { useMessages } from "gt-react-native";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its t3.json. The
 * new-task flow and the home pending-drafts list both read the default
 * workspace mode here, so a draft that never picked one shows what it sends.
 * Every read is a shared per-environment or per-project atom.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null) {
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentConnection(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    m,
  );
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const notCodexProjectFileQuery = useEnvironmentQuery(
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: NOT_CODEX_CORE_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const notCodexProjectFileData = notCodexProjectFileQuery.data as ProjectReadFileResult | null;
  const notCodexProjectFile =
    notCodexProjectFileData === null ||
    notCodexProjectFileData.exists === false ||
    notCodexProjectFileData.truncated
      ? null
      : parseNotCodexProjectFile(notCodexProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    notCodexProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While t3.json loads, the environment default is provisional; t3.json may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!notCodexProjectFileQuery.isPending && !fileAccessPending);
  const retryFailedProjectFile = () => {
    if (notCodexProjectFileQuery.error !== null && !notCodexProjectFileQuery.isPending) {
      notCodexProjectFileQuery.refresh();
    }
  };
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
    retryFailedProjectFile,
  };
}
