import {
  CommandId,
  MessageId,
  VcsListRefsInput,
  VcsListRefsResult,
  TrimmedNonEmptyString,
  type ThreadId,
} from "@notcodex/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/unstable/ai";
import { ServerConfig } from "../../config.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeLaunchWorkspace } from "../../orchestration-v2/LaunchWorkspace.ts";
import { makeProviderCaller } from "../../orchestration-v2/WorktreeHandoff.ts";
import { SuppressRepositoryCommands } from "../../vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../../vcs/VcsStatusBroadcaster.ts";
import { McpInvocationContext, type McpInvocationScope } from "../McpInvocationContext.ts";
import { awaitWorktreeDetach, currentSessionAccess } from "../McpProviderSession.ts";

const { canAccess, enabled } = currentSessionAccess("worktree");

const ref = TrimmedNonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^(?![-.])(?!.*\.\.)(?!.*\/\/)[^\s\p{Cc}~^:?*[\\]+$/u),
);
const params = Schema.Struct({
  branch: ref,
  baseRef: Schema.optional(ref),
  startFromOrigin: Schema.optional(Schema.Boolean),
  runSetupScript: Schema.optional(Schema.Boolean),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
const setupResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("started"),
    scriptName: Schema.String,
    terminalId: Schema.String,
  }),
  Schema.Struct({ status: Schema.Literals(["no-script", "skipped"]) }),
  Schema.Struct({ status: Schema.Literal("failed"), detail: Schema.String }),
]);
const shared = {
  failure: Schema.String,
  dependencies: [McpInvocationContext],
};
export const WorktreeToolkit = Toolkit.make(
  Tool.make("notcodex_worktree_status", {
    ...shared,
    description: "Check this thread's branch, project root and worktree before a handoff.",
    success: Schema.Struct({
      attached: Schema.Boolean,
      worktreePath: Schema.NullOr(Schema.String),
      branch: Schema.NullOr(Schema.String),
      projectWorkspaceRoot: Schema.String,
      defaultStartFromOrigin: Schema.Boolean,
    }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("notcodex_worktree_list", {
    ...shared,
    description: "List branch refs and checkout paths for this thread's Git repository.",
    parameters: Schema.Struct({
      query: VcsListRefsInput.fields.query,
      cursor: VcsListRefsInput.fields.cursor,
      limit: VcsListRefsInput.fields.limit,
      refKind: VcsListRefsInput.fields.refKind,
      includeMatchingRemoteRefs: VcsListRefsInput.fields.includeMatchingRemoteRefs,
    }),
    success: VcsListRefsResult,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("notcodex_worktree_handoff", {
    ...shared,
    description:
      "Move this thread to a new Git branch and worktree. Call last in your turn. Use outside Plan mode. Defaults to the local branch. Fetching from origin and running repository hooks or setup require Full access. The server resumes the original request there only if the calling turn is still active.",
    parameters: params,
    success: Schema.Struct({
      worktreePath: Schema.String,
      branch: Schema.String,
      baseRef: Schema.String,
      startedFromOrigin: Schema.Boolean,
      setupScript: setupResult,
      continuation: Schema.Union([
        Schema.Struct({ status: Schema.Literal("scheduled"), delivery: Schema.Literal("started") }),
        Schema.Struct({ status: Schema.Literal("skipped") }),
      ]),
    }),
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, false)
    .annotate(McpSchema.EnabledWhen, enabled),
);

const detail = (error: unknown) => (error instanceof Error ? error.message : String(error));
// A cached status can name the previous branch after a checkout. Resolve
// the branch at handoff time without scanning the workspace for changes.
export const resolveWorktreeBase = Effect.fn("WorktreeMcp.resolveBase")(function* (
  git: Pick<GitWorkflowService["Service"], "repositoryRoot" | "currentBranch">,
  cwd: string,
  explicit: string | undefined,
) {
  const root = yield* git
    .repositoryRoot(cwd)
    .pipe(Effect.provideService(SuppressRepositoryCommands, true));
  if (root === null) return yield* Effect.fail("The project is not a Git repository.");
  const baseRef = explicit ?? (yield* git.currentBranch(cwd));
  if (!baseRef || !Schema.is(ref)(baseRef))
    return yield* Effect.fail("Specify a base branch for this checkout.");
  return baseRef;
});

export const makeWorktreeHandlers = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const git = yield* GitWorkflowService;
  const launch = yield* makeLaunchWorkspace;
  const broadcaster = yield* VcsStatusBroadcaster;
  const engine = yield* OrchestrationEngineService;
  const caller = yield* makeProviderCaller;
  const crypto = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const { worktreesDir } = yield* ServerConfig;
  const pending = new Set<ThreadId>();

  const load = Effect.fn("WorktreeMcp.load")(function* (scope: McpInvocationScope) {
    if (!canAccess(scope))
      return yield* Effect.fail("This provider session no longer owns the thread.");
    const row = yield* query.getThreadShellById(scope.threadId);
    if (Option.isNone(row) || row.value.archivedAt)
      return yield* Effect.fail("The thread is unavailable.");
    const thread = row.value;
    const project = yield* query.getProjectShellById(thread.projectId);
    if (Option.isNone(project)) return yield* Effect.fail("The project is unavailable.");
    return { thread, root: project.value.workspaceRoot };
  });
  const handoff = Effect.fn("WorktreeMcp.handoff")(function* (
    scope: McpInvocationScope,
    input: typeof params.Type,
  ) {
    const { threadId } = scope;
    const { thread, root } = yield* load(scope);
    if (thread.worktreePath || thread.sideChatOf)
      return yield* Effect.fail("Start from a project thread in its original checkout.");
    if (thread.interactionMode === "plan")
      return yield* Effect.fail("Leave Plan mode before moving the thread.");
    const restricted =
      thread.runtimeMode !== "full-access" || thread.session?.runtimeMode !== "full-access";
    if (restricted && input.startFromOrigin)
      return yield* Effect.fail(
        "Fetching from origin requires Full access. Use a local base branch.",
      );
    const source = yield* caller(threadId);
    if (
      !source ||
      source.status !== "running" ||
      source.stopped ||
      source.instanceId !== scope.providerInstanceId ||
      thread.session?.activeTurnId !== source.turnId ||
      thread.backgroundLiveness
    )
      return yield* Effect.fail(
        "A worktree handoff requires the calling turn to be active without background work.",
      );
    const baseRef = yield* resolveWorktreeBase(git, root, input.baseRef);
    const id = yield* crypto.randomUUIDv4;
    const dest = path.join(worktreesDir, "launch", id);
    const branch = input.branch;
    if (!canAccess(scope)) return yield* Effect.fail("The provider session changed.");
    // The move ends the calling session. A disconnect after the checkout
    // must not abandon a committed move or remove its destination.
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const { worktree, startedFromOrigin } = yield* launch.createWorktree({
          cwd: root,
          baseRef,
          branch,
          path: dest,
          startFromOrigin: input.startFromOrigin,
        });
        if (worktree.path !== dest || worktree.refName !== branch)
          return yield* Effect.fail("Git returned an unexpected checkout.");
        const command = {
          type: "thread.workspace.move",
          threadId,
          commandId: CommandId.make("server:worktree:" + id),
          projectId: thread.projectId,
          expectedProjectId: thread.projectId,
          expectedWorktreePath: null,
          worktreePath: dest,
        } as const;
        const committed = yield* engine
          .dispatch(command, {
            worktreeHandoff: {
              runId: source.runId,
              turnId: source.turnId,
              instanceId: source.instanceId,
              projectRoot: root,
              isCurrent: (current) =>
                canAccess(scope) &&
                current.runtimeMode === thread.runtimeMode &&
                current.session?.runtimeMode === thread.session?.runtimeMode &&
                current.interactionMode !== "plan",
              branch,
              messageId: MessageId.make("worktree:" + id),
            },
          })
          .pipe(
            awaitWorktreeDetach(scope),
            Effect.tapError((error) =>
              Effect.gen(function* () {
                // Only remove our empty checkout after a definite rejection. A
                // persistence error may have happened after the commit succeeded.
                if (error._tag === "OrchestrationCommandInvariantError")
                  yield* git
                    .removeWorktree({ cwd: root, path: dest, force: false })
                    .pipe(Effect.ignore({ log: true }));
              }),
            ),
          );
        yield* broadcaster.refreshStatus(dest).pipe(Effect.ignore({ log: true }));
        // The caller may have disconnected during Git or the user may have
        // reduced access. Recheck the committed destination before setup.
        const allowSetup =
          !restricted &&
          input.runSetupScript !== false &&
          committed.worktreeContinuation &&
          (yield* query.getThreadShellById(threadId).pipe(
            Effect.map(
              (row) =>
                Option.isSome(row) &&
                row.value.worktreePath === dest &&
                !row.value.archivedAt &&
                row.value.runtimeMode === "full-access" &&
                row.value.interactionMode !== "plan",
            ),
            Effect.orElseSucceed(() => false),
          ));
        const setupScript = !allowSetup
          ? { status: "skipped" as const }
          : yield* launch
              .startSetup({
                threadId,
                projectId: thread.projectId,
                projectCwd: root,
                worktreePath: dest,
              })
              .pipe(
                Effect.catch((error) =>
                  Effect.succeed({ status: "failed" as const, detail: detail(error) }),
                ),
              );
        return {
          worktreePath: dest,
          branch,
          baseRef,
          startedFromOrigin,
          setupScript,
          continuation: committed.worktreeContinuation
            ? { status: "scheduled" as const, delivery: "started" as const }
            : { status: "skipped" as const },
        };
      }).pipe(Effect.provideService(SuppressRepositoryCommands, restricted)),
    );
  });

  return WorktreeToolkit.of({
    notcodex_worktree_status: () =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          const { thread, root } = yield* load(scope);
          const status = yield* broadcaster
            .refreshLocalStatus(thread.worktreePath ?? root)
            .pipe(Effect.orElseSucceed(() => null));
          return {
            attached: thread.worktreePath !== null,
            worktreePath: thread.worktreePath,
            branch: status?.refName ?? thread.branch,
            projectWorkspaceRoot: root,
            defaultStartFromOrigin: false,
          };
        }).pipe(Effect.provideService(SuppressRepositoryCommands, true), Effect.mapError(detail)),
      ),
    notcodex_worktree_list: (input) =>
      McpInvocationContext.use((scope) =>
        load(scope).pipe(
          Effect.flatMap(
            Effect.fnUntraced(function* ({ thread, root }) {
              // Storage cleanup can leave a directory after the worktree has gone.
              const cwd = thread.worktreePath;
              if (cwd && cwd !== root && (yield* fs.exists(cwd))) {
                const refs = yield* git.listRefs({ ...input, cwd });
                if (refs.isRepo) return refs;
              }
              return yield* git.listRefs({ ...input, cwd: root });
            }),
          ),
          Effect.provideService(SuppressRepositoryCommands, true),
          Effect.mapError(detail),
        ),
      ),
    notcodex_worktree_handoff: (input) =>
      McpInvocationContext.use((scope) =>
        Effect.suspend(() => {
          if (pending.has(scope.threadId)) return Effect.fail("A handoff is already in progress.");
          pending.add(scope.threadId);
          return handoff(scope, input).pipe(
            Effect.mapError(detail),
            Effect.ensuring(Effect.sync(() => pending.delete(scope.threadId))),
          );
        }),
      ),
  });
});

export const WorktreeRegistrationLive = McpServer.toolkit(WorktreeToolkit).pipe(
  Layer.provide(WorktreeToolkit.toLayer(makeWorktreeHandlers)),
);
