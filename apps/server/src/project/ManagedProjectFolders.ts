import * as Schema from "effect/Schema";
import {
  CommandId,
  ProjectId,
  type ThreadId,
  type OrchestrationCommand,
  type OrchestrationReadModel,
} from "@notcodex/contracts";
import { isScratchProjectId, SCRATCH_PROJECT_PREFIX } from "@notcodex/shared/path";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";

const isInvariantError = Schema.is(OrchestrationCommandInvariantError);
const reject = (detail: string) =>
  new OrchestrationCommandInvariantError({ commandType: "projects.ensureScratch", detail });

export const makeManagedProjectFolders = Effect.gen(function* () {
  const { baseDir } = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const uuid = crypto.randomUUIDv4;
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  // A checkout above the app home would share Git status and checkpoint
  // refs between unrelated threads. Check both the home and a symlink target.
  const outsideCheckout = Effect.fnUntraced(function* (dir: string, checkedParent?: string) {
    for (let current = dir; ; current = path.dirname(current)) {
      if (
        (yield* fs.exists(path.join(current, ".git"))) ||
        ((yield* fs.exists(path.join(current, "HEAD"))) &&
          (yield* fs.exists(path.join(current, "objects"))) &&
          (yield* fs.exists(path.join(current, "refs"))))
      )
        return yield* reject("No project requires an app data folder outside a Git repository.");
      if (current === path.dirname(current) || path.dirname(current) === checkedParent) break;
    }
  });

  const root = Effect.gen(function* () {
    const home = yield* fs.realPath(baseDir);
    yield* outsideCheckout(home);
    const dir = path.join(home, "scratch");
    yield* fs.makeDirectory(dir, { recursive: true });
    const real = yield* fs.realPath(dir);
    if (real === home || real === path.dirname(real))
      return yield* reject("Invalid No project folder.");
    yield* outsideCheckout(real, home);
    return real;
  }).pipe(Effect.timeout("3 seconds"));

  const ensure = (
    engine: Pick<OrchestrationEngineShape, "dispatch">,
    query: Pick<ProjectionSnapshotQueryShape, "getActiveProjectByWorkspaceRoot">,
  ) =>
    Effect.gen(function* () {
      const workspaceRoot = yield* root;
      const find = Effect.gen(function* () {
        const existing = yield* query.getActiveProjectByWorkspaceRoot(workspaceRoot);
        if (Option.isNone(existing)) return null;
        if (!isScratchProjectId(existing.value.id))
          return yield* reject("Another project already uses the No project folder.");
        return { projectId: existing.value.id };
      });
      const existing = yield* find;
      if (existing) return existing;
      const projectId = ProjectId.make(SCRATCH_PROJECT_PREFIX + (yield* uuid));
      const result = yield* Effect.result(
        engine.dispatch({
          type: "project.create",
          projectId,
          commandId: CommandId.make("scratch-project:" + projectId),
          title: "No project",
          workspaceRoot,
          createdAt: yield* now,
        }),
      );
      if (result._tag === "Success") return { projectId };
      // A different client may have committed its create while we waited.
      const winner = yield* find;
      if (winner) return winner;
      return yield* result.failure;
    });

  const claim = Effect.fn("ManagedProjectFolders.claim")(function* (
    expectedRoot: string,
    threadId: ThreadId,
    title: string,
  ) {
    const dir = yield* root;
    if (dir !== expectedRoot)
      return yield* reject("The No project folder changed. Reopen the project.");
    const date = (yield* now).slice(0, 10);
    const words = title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .slice(0, 5)
      .join("-")
      .slice(0, 48)
      .replace(/-+$/, "");
    const suffix = threadId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(-8);
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = attempt === 0 && suffix ? suffix : (yield* uuid).slice(0, 8);
      const folder = path.join(dir, [date, words, id].filter(Boolean).join("-"));
      // An existing directory may contain files from a deleted thread. Never adopt it.
      const created = yield* fs.makeDirectory(folder).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
      );
      if (created) return folder;
    }
    return yield* reject("Could not reserve a new folder for this thread.");
  });
  const forCommand = Effect.fnUntraced(function* (
    command: OrchestrationCommand,
    model: OrchestrationReadModel,
  ) {
    const invalid = (detail: string, cause?: unknown) =>
      new OrchestrationCommandInvariantError({ commandType: command.type, detail, cause });
    const checked = <A, E>(task: Effect.Effect<A, E>) =>
      task.pipe(
        Effect.mapError((cause) =>
          invalid(
            isInvariantError(cause)
              ? cause.detail
              : "Could not prepare a private folder for this thread.",
            cause,
          ),
        ),
      );
    if (command.type === "project.create" && isScratchProjectId(command.projectId)) {
      if (command.workspaceRoot !== (yield* checked(root)))
        return yield* invalid("Invalid No project location.");
      return;
    }
    if (command.type === "project.workspace.repair" || command.type === "project.meta.update") {
      if (
        isScratchProjectId(command.projectId) &&
        command.workspaceRoot !== undefined &&
        command.workspaceRoot !==
          model.projects.find((project) => project.id === command.projectId)?.workspaceRoot
      )
        return yield* invalid("The No project root is managed by the server.");
      return;
    }
    if (command.type === "thread.meta.update" && command.worktreePath !== undefined) {
      const thread = model.threads.find((t) => t.id === command.threadId);
      if (
        thread &&
        isScratchProjectId(thread.projectId) &&
        command.worktreePath !== thread.worktreePath
      )
        return yield* invalid("Use Move thread to change a No project folder.");
      return;
    }
    if (command.type === "thread.fork") {
      const source = model.threads.find((t) => t.id === command.sourceThreadId);
      if (!source || !isScratchProjectId(source.projectId)) return;
      const project = model.projects.find((p) => p.id === source.projectId && p.deletedAt === null);
      if (!project) return yield* invalid("No project is unavailable.");
      return yield* checked(claim(project.workspaceRoot, command.threadId, source.title));
    }
    const launch =
      command.type === "message.dispatch" && command.dispatchMode.type === "defer_start"
        ? command.dispatchMode
        : undefined;
    if (
      command.type !== "thread.create" &&
      command.type !== "thread.workspace.move" &&
      command.type !== "message.dispatch"
    )
      return;
    const projectId =
      command.type === "message.dispatch" ? launch?.createThread.projectId : command.projectId;
    if (!isScratchProjectId(projectId)) return;
    if (
      (launch && (launch.workspaceStrategy.type !== "root" || launch.workspaceStrategy.branch)) ||
      (command.type === "thread.create" && (command.branch || command.worktreePath)) ||
      (command.type === "thread.workspace.move" && command.worktreePath)
    )
      return yield* invalid(
        "No project uses a new folder for each thread. Choose a project to use a Git worktree.",
      );
    const project = model.projects.find((p) => p.id === projectId && p.deletedAt === null);
    if (!project) return yield* invalid("No project is unavailable.");
    const title =
      command.type === "thread.create"
        ? command.title
        : command.type === "thread.workspace.move"
          ? model.threads.find((t) => t.id === command.threadId)?.title
          : launch?.createThread.title;
    return yield* checked(claim(project.workspaceRoot, command.threadId, title ?? ""));
  });
  return { ensure, forCommand };
});
