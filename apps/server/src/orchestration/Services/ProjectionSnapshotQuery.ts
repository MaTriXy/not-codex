import type { WorkspaceCheckpointBase } from "../../checkpointing/Utils.ts";
/**
 * ProjectionSnapshotQuery - Read-model snapshot query service interface.
 *
 * Exposes the current orchestration projection snapshot for read-only API
 * access.
 *
 * @module ProjectionSnapshotQuery
 */
import type {
  CheckpointRef,
  BackgroundTaskWait,
  OrchestrationCheckpointSummary,
  OrchestrationProject,
  OrchestrationProjectShell,
  OrchestrationReadModel,
  OrchestrationShellSnapshot,
  OrchestrationThread,
  OrchestrationThreadDetailSnapshot,
  OrchestrationThreadDetailWindow,
  OrchestrationThreadShell,
  DelegatedTaskSnapshot,
  DelegatedTaskSummary,
  StopSubagentInput,
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
  OrchestrationV2RunHistory,
  OrchestrationV2RunHistoryInput,
  ProjectId,
  ThreadId,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import type * as Option from "effect/Option";
import type * as Effect from "effect/Effect";

import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";

export interface ProjectionSnapshotCounts {
  readonly projectCount: number;
  readonly threadCount: number;
}

export interface ProjectionSnapshotSequence {
  readonly snapshotSequence: number;
}

export interface ProjectionThreadCheckpointContext {
  readonly workspaceBase?: WorkspaceCheckpointBase;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly worktreePath: string | null;
  readonly checkpoints: ReadonlyArray<OrchestrationCheckpointSummary>;
}

export interface ProjectionFullThreadDiffContext {
  readonly workspaceBase?: WorkspaceCheckpointBase;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly worktreePath: string | null;
  readonly crossesContextBoundary?: boolean;
  readonly latestCheckpointTurnCount: number;
  readonly toCheckpointRef: CheckpointRef | null;
}

export interface AwarenessThread {
  readonly thread: Option.Option<OrchestrationThreadShell>;
  readonly run: import("@notcodex/shared/agentAwareness").AgentAwarenessRun | null;
  readonly waitId?: string | null;
  readonly waitAt?: string | null;
  readonly ancestors?: readonly ThreadId[];
  readonly coordinatorQuestion?: boolean;
  readonly localTask?: boolean;
}

export interface ProjectionThreadDetailQuery {
  /**
   * Limit activities before SQLite returns and decodes their payloads.
   * Any explicit filter omits pinned-request reads. An empty list also skips
   * the activity query. Omit this option to preserve the full detail response.
   */
  readonly activityKinds?: ReadonlyArray<string>;
}

/**
 * ProjectionSnapshotQueryShape - Service API for read-model snapshots.
 */
export interface ProjectionSnapshotQueryShape {
  /** Select actionable waits first, then live work and results completed after the link started. */
  readonly getAwarenessThreadIds?: (
    completedAfter: string,
  ) => Effect.Effect<readonly ThreadId[], ProjectionRepositoryError>;
  /** Read the notification owner and its shell in the same transaction. */
  readonly getAwarenessThreadById?: (
    threadId: ThreadId,
  ) => Effect.Effect<AwarenessThread, ProjectionRepositoryError>;
  /** Read live background activity without loading shell rows for a whole project. */
  readonly hasBackgroundWork?: (threadId: ThreadId) => boolean;
  readonly getBackgroundWait?: (threadId: ThreadId) => BackgroundTaskWait | null;
  /**
   * Read the lightweight command snapshot used to bootstrap the in-memory
   * orchestration engine without hydrating message/activity/checkpoint bodies.
   */
  readonly getCommandReadModel: () => Effect.Effect<
    OrchestrationReadModel,
    ProjectionRepositoryError
  >;

  /**
   * Read the latest orchestration projection snapshot.
   *
   * Rehydrates from projection tables and derives snapshot sequence from
   * projector cursor state.
   */
  readonly getSnapshot: () => Effect.Effect<OrchestrationReadModel, ProjectionRepositoryError>;

  /**
   * Read the latest orchestration shell snapshot.
   *
   * Returns only projects and thread shell summaries so clients can bootstrap
   * lightweight navigation state without hydrating every thread body.
   */
  readonly getShellSnapshot: () => Effect.Effect<
    OrchestrationShellSnapshot,
    ProjectionRepositoryError
  >;

  /**
   * Read archived thread shell summaries for the archive page.
   *
   * This query is separate from the main shell snapshot so archived threads
   * are never bootstrapped into normal navigation state.
   */
  readonly getArchivedShellSnapshot: () => Effect.Effect<
    OrchestrationShellSnapshot,
    ProjectionRepositoryError
  >;

  /**
   * Read the latest projection snapshot sequence without hydrating read-model
   * entities.
   */
  readonly getSnapshotSequence: () => Effect.Effect<
    ProjectionSnapshotSequence,
    ProjectionRepositoryError
  >;

  /**
   * Read aggregate projection counts without hydrating the full read model.
   */
  readonly getCounts: () => Effect.Effect<ProjectionSnapshotCounts, ProjectionRepositoryError>;

  /**
   * Read the active project for an exact workspace root match.
   */
  readonly getActiveProjectByWorkspaceRoot: (
    workspaceRoot: string,
  ) => Effect.Effect<Option.Option<OrchestrationProject>, ProjectionRepositoryError>;

  /** Resolve just the project rows to validate a saved shell without reading threads. */
  readonly getShellProjects?: () => Effect.Effect<
    ReadonlyArray<OrchestrationProjectShell>,
    ProjectionRepositoryError
  >;

  /**
   * Read a single active project shell row by id.
   */
  readonly getProjectShellById: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, ProjectionRepositoryError>;

  /**
   * Read the earliest active thread for a project.
   */
  readonly getFirstActiveThreadIdByProjectId: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<ThreadId>, ProjectionRepositoryError>;

  /**
   * Read the checkpoint context needed to resolve a single thread diff.
   */
  readonly getThreadCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProjectionThreadCheckpointContext>, ProjectionRepositoryError>;

  /**
   * Read only the narrow context needed to compute a full-thread diff from
   * checkpoint 0 to a specific turn count.
   */
  readonly getFullThreadDiffContext: (
    threadId: ThreadId,
    toTurnCount: number,
  ) => Effect.Effect<Option.Option<ProjectionFullThreadDiffContext>, ProjectionRepositoryError>;

  /**
   * Read an active thread shell by id. Archive cleanup can include archived rows.
   */
  readonly getThreadShellById: (
    threadId: ThreadId,
    options?: { readonly includeArchived: boolean },
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError>;

  readonly linkedTaskFeed?: ReturnType<
    typeof import("../../peer/LinkedTaskFeed.ts").makeLinkedTaskFeed
  >;
  readonly getTaskRelationships?: () => Effect.Effect<
    readonly import("@notcodex/contracts").TaskRelationship[],
    ProjectionRepositoryError
  >;
  readonly getDelegatedStopTarget?: (
    input: StopSubagentInput,
  ) => Effect.Effect<
    Pick<DelegatedTaskSummary, "childThreadId" | "status"> | undefined,
    ProjectionRepositoryError
  >;
  readonly getDelegatedTasks?: (
    threadId: ThreadId,
  ) => Effect.Effect<DelegatedTaskSnapshot, ProjectionRepositoryError>;
  readonly searchThreads: (
    input: OrchestrationSearchThreadsInput,
  ) => Effect.Effect<OrchestrationSearchThreadsResult, ProjectionRepositoryError>;
  readonly getRunHistory: (
    input: OrchestrationV2RunHistoryInput,
  ) => Effect.Effect<OrchestrationV2RunHistory, ProjectionRepositoryError>;

  /**
   * Read a single active thread detail snapshot by id.
   */
  readonly getThreadDetailById: (
    threadId: ThreadId,
    query?: ProjectionThreadDetailQuery,
  ) => Effect.Effect<Option.Option<OrchestrationThread>, ProjectionRepositoryError>;

  /**
   * Read a single active thread detail together with the projection snapshot
   * sequence in one consistent transaction, so the returned `snapshotSequence`
   * exactly matches the state reflected in `thread` (no interleaving projector
   * update between the two reads).
   *
   * Client activity payloads are projected in batches. Collection-level pruning
   * still runs across the complete result before transmission.
   */
  readonly getThreadDetailSnapshot: (
    threadId: ThreadId,
    window?: OrchestrationThreadDetailWindow,
  ) => Effect.Effect<Option.Option<OrchestrationThreadDetailSnapshot>, ProjectionRepositoryError>;
}

/**
 * ProjectionSnapshotQuery - Service tag for projection snapshot queries.
 */
export class ProjectionSnapshotQuery extends Context.Service<
  ProjectionSnapshotQuery,
  ProjectionSnapshotQueryShape
>()("notcodex/orchestration/Services/ProjectionSnapshotQuery") {}
