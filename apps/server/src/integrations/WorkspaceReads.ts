import type { ProjectId, ThreadId } from "@notcodex/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@notcodex/contracts/orchestrationV2";
import type { Project } from "@notcodex/contracts/project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ActiveThreadListEntry } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";

export class WorkspaceReadError extends Schema.TaggedError<WorkspaceReadError>()(
  "WorkspaceReadError",
  {
    subject: Schema.Literals(["project", "projects", "thread", "threads"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not read the ${this.subject}.`;
  }
}

/** The only way an integration reads threads and projects. It changes nothing. */
export class WorkspaceReads extends Context.Service<
  WorkspaceReads,
  {
    readonly project: (id: ProjectId) => Effect.Effect<Option.Option<Project>, WorkspaceReadError>;
    readonly projects: Effect.Effect<ReadonlyArray<Project>, WorkspaceReadError>;
    /** Nothing for a thread that does not exist or was deleted. */
    readonly thread: (
      id: ThreadId,
    ) => Effect.Effect<Option.Option<OrchestrationV2ThreadShell>, WorkspaceReadError>;
    /** Active threads, without subagents. */
    readonly threads: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<ActiveThreadListEntry>, WorkspaceReadError>;
  }
>()("notcodex/integrations/WorkspaceReads") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const failed = (subject: WorkspaceReadError["subject"]) =>
    Effect.mapError((cause: unknown) => new WorkspaceReadError({ subject, cause }));
  return WorkspaceReads.of({
    project: Effect.fn("WorkspaceReads.project")((id) =>
      projects.getById(id).pipe(failed("project")),
    ),
    projects: projects.snapshot.pipe(
      Effect.map((snapshot) => snapshot.projects),
      failed("projects"),
    ),
    thread: Effect.fn("WorkspaceReads.thread")((id) =>
      threads.getThreadShell(id).pipe(
        Effect.map((shell) =>
          shell === null || shell.deletedAt !== null ? Option.none() : Option.some(shell),
        ),
        failed("thread"),
      ),
    ),
    threads: Effect.fn("WorkspaceReads.threads")((projectId) =>
      threads.listProjectThreads({ projectId, includeSubagents: false }).pipe(failed("threads")),
    ),
  });
});

export const layer = Layer.effect(WorkspaceReads, make);
