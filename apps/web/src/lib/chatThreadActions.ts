import { scopeProjectRef } from "@notcodex/client-runtime/environment";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@notcodex/contracts";
import { shouldCreateNewThreadInCurrentProject } from "../components/Sidebar.logic";
import type { DraftThreadEnvMode } from "../composerDraftStore";

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  branch: string | null;
  worktreePath: string | null;
}

interface DraftThreadContextLike extends ThreadContextLike {
  envMode: DraftThreadEnvMode;
  startFromOrigin: boolean;
}

interface NewThreadHandler {
  (
    projectRef: ScopedProjectRef,
    options?: {
      branch?: string | null;
      worktreePath?: string | null;
      envMode?: DraftThreadEnvMode;
      startFromOrigin?: boolean;
    },
  ): Promise<unknown>;
}

type NewThreadOptions = NonNullable<Parameters<NewThreadHandler>[1]>;

export interface ChatThreadActionContext {
  readonly activeDraftThread: DraftThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly handleNewThread: NewThreadHandler;
}

export function resolveNewDraftStartFromOrigin(input: {
  envMode: DraftThreadEnvMode;
  newWorktreesStartFromOrigin: boolean;
}): boolean {
  return input.envMode === "worktree" && input.newWorktreesStartFromOrigin;
}

export function resolveThreadActionProjectRef(
  context: ChatThreadActionContext,
): ScopedProjectRef | null {
  if (context.activeThread) {
    return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
  }
  if (context.activeDraftThread) {
    return scopeProjectRef(
      context.activeDraftThread.environmentId,
      context.activeDraftThread.projectId,
    );
  }
  return context.defaultProjectRef;
}

function buildContextualThreadOptions(context: ChatThreadActionContext): NewThreadOptions {
  return {
    branch: context.activeThread?.branch ?? context.activeDraftThread?.branch ?? null,
    worktreePath:
      context.activeThread?.worktreePath ?? context.activeDraftThread?.worktreePath ?? null,
    envMode:
      context.activeDraftThread?.envMode ??
      (context.activeThread?.worktreePath ? "worktree" : "local"),
    ...(context.activeDraftThread
      ? { startFromOrigin: context.activeDraftThread.startFromOrigin }
      : {}),
  };
}

export async function startNewThreadInProjectFromContext(
  context: ChatThreadActionContext,
  projectRef: ScopedProjectRef,
): Promise<void> {
  const contextualProjectRef = resolveThreadActionProjectRef(context);
  const matchesContext =
    contextualProjectRef?.environmentId === projectRef.environmentId &&
    contextualProjectRef.projectId === projectRef.projectId;
  if (!matchesContext) {
    await context.handleNewThread(projectRef);
    return;
  }
  await context.handleNewThread(projectRef, buildContextualThreadOptions(context));
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  await startNewThreadInProjectFromContext(context, projectRef);
  return true;
}

/**
 * The New thread button and its shortcut, so both always agree. A project named
 * by the sidebar filter wins; otherwise several projects need the picker.
 * Shift+click keeps its meaning: the current thread's project.
 */
export async function requestNewThread(
  context: ChatThreadActionContext,
  input: {
    readonly shiftKey: boolean;
    readonly projectCount: number;
    readonly filteredProjectRef: ScopedProjectRef | null;
    readonly openPicker: () => void;
  },
): Promise<void> {
  if (!input.shiftKey && input.filteredProjectRef !== null) {
    await startNewThreadInProjectFromContext(context, input.filteredProjectRef);
    return;
  }
  if (shouldCreateNewThreadInCurrentProject(input.shiftKey, input.projectCount)) {
    await startNewThreadFromContext(context);
    return;
  }
  input.openPicker();
}

export async function startNewLocalThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return false;
  }

  await context.handleNewThread(projectRef);
  return true;
}
