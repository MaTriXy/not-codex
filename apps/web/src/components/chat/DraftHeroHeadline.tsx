import { scopedProjectKey, scopeProjectRef } from "@notcodex/client-runtime/environment";
import type { ScopedProjectRef } from "@notcodex/contracts";
import { isScratchProjectId } from "@notcodex/shared/path";
import { FolderPlusIcon, MessageSquareIcon } from "lucide-react";
import { useCallback, useMemo } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchEnvironments, useStartScratchThread } from "~/hooks/useScratchThread";
import { useProjects, useThreadShells } from "~/state/entities";
import { sortScopedProjectsForSidebar } from "../Sidebar.logic";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

interface DraftHeroHeadlineProps {
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

// Changing the repo of a draft moves the typed content along:
// the user started writing in the wrong project, not a new task.
const MOVE_DRAFT = { replace: true, carryComposerContent: true } as const;

export function DraftHeroHeadline({
  activeProjectRef,
  activeProjectTitle,
}: DraftHeroHeadlineProps) {
  const projects = useProjects();
  const threads = useThreadShells();
  const handleNewThread = useNewThreadHandler();
  const openAddProject = useCallback(() => openCommandPalette({ open: "add-project" }), []);

  const scratchEnvironments = useScratchEnvironments();
  const startScratchThread = useStartScratchThread();

  const orderedProjects = useMemo(
    () =>
      sortScopedProjectsForSidebar(projects, threads, "updated_at").filter(
        // "No project" has its own menu item, which also works before the folder exists.
        (project) =>
          !isScratchProjectId(project.id) ||
          !scratchEnvironments.some((row) => row.environmentId === project.environmentId),
      ),
    [projects, scratchEnvironments, threads],
  );
  const isScratchDraft = isScratchProjectId(activeProjectRef?.projectId);
  const scratchChoices = scratchEnvironments.filter(
    (row) => !isScratchDraft || row.environmentId !== activeProjectRef?.environmentId,
  );
  const projectByKey = useMemo(
    () =>
      new Map(
        orderedProjects.map(
          (project) =>
            [
              scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
              project,
            ] as const,
        ),
      ),
    [orderedProjects],
  );
  const activeProjectKey = activeProjectRef === null ? "" : scopedProjectKey(activeProjectRef);
  const hasResolvedProject = activeProjectTitle !== null;
  const canChooseProject = orderedProjects.length > 0 || scratchChoices.length > 0;
  const shouldShowProjectMenu = canChooseProject;

  const projectSelector = shouldShowProjectMenu ? (
    <Menu>
      <MenuTrigger
        aria-label={hasResolvedProject ? "Change project" : "Choose a project"}
        className="pointer-events-auto inline-block max-w-64 truncate border-foreground/60 border-b border-dotted align-bottom text-foreground transition-colors hover:border-foreground/80 focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        title={activeProjectTitle ?? undefined}
      >
        {activeProjectTitle ?? "Choose a project"}
      </MenuTrigger>
      <MenuPopup align="center" className="max-h-80 w-64 overflow-y-auto">
        <MenuRadioGroup
          value={activeProjectKey}
          onValueChange={(value) => {
            const project = projectByKey.get(value as string);
            if (!project || value === activeProjectKey) {
              return;
            }
            void handleNewThread(scopeProjectRef(project.environmentId, project.id), MOVE_DRAFT);
          }}
        >
          {orderedProjects.map((project) => {
            const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
            return (
              <MenuRadioItem key={key} value={key} closeOnClick>
                <span className="block min-w-0 truncate" title={project.title}>
                  {project.title}
                </span>
              </MenuRadioItem>
            );
          })}
        </MenuRadioGroup>
        {orderedProjects.length > 0 ? <MenuSeparator /> : null}
        {scratchChoices.map(({ environmentId, machineLabel }) => (
          <MenuItem
            key={environmentId}
            onClick={() => void startScratchThread(environmentId, MOVE_DRAFT)}
          >
            <MessageSquareIcon />
            <span className="min-w-0 truncate">
              No project{machineLabel ? ` on ${machineLabel}` : null}
            </span>
          </MenuItem>
        ))}
        <MenuItem onClick={openAddProject}>
          <FolderPlusIcon />
          New project
        </MenuItem>
      </MenuPopup>
    </Menu>
  ) : (
    <button
      type="button"
      onClick={openAddProject}
      className="pointer-events-auto inline cursor-pointer border-current border-b border-dotted align-baseline text-muted-foreground/60 underline-offset-8 transition-opacity hover:opacity-75 focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      {activeProjectTitle ?? "Add a project"}
    </button>
  );

  return (
    <h1 className="mx-auto w-full max-w-5xl text-center font-normal text-3xl text-foreground tracking-tight sm:text-5xl">
      {hasResolvedProject ? (
        <>
          What should we build {isScratchDraft ? "with" : "in"} {projectSelector}?
        </>
      ) : canChooseProject ? (
        <>{projectSelector} to start</>
      ) : (
        <>Add a project to start</>
      )}
    </h1>
  );
}
