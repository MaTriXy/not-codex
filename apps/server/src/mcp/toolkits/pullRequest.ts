import { CommandId, TrimmedNonEmptyString } from "@notcodex/contracts";
import { matchesLinkedPullRequestUrl, parseChangeRequestUrl } from "@notcodex/shared/sourceControl";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/unstable/ai";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { makeProviderCaller } from "../../orchestration-v2/WorktreeHandoff.ts";
import { McpInvocationContext, type McpInvocationScope } from "../McpInvocationContext.ts";
import { currentSessionAccess } from "../McpProviderSession.ts";

const { canAccess, enabled } = currentSessionAccess("pullRequest");
const common = {
  dependencies: [McpInvocationContext],
  parameters: Schema.Struct({
    url: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
  failure: Schema.String,
  success: Schema.Struct({ url: Schema.String, linked: Schema.Boolean }),
};
export const PullRequestToolkit = Toolkit.make(
  Tool.make("notcodex_link_pull_request", {
    ...common,
    description:
      "Link a pull request URL from this project to the current thread. This does not change the remote PR. A thread holds one link. Leave Plan mode first.",
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("notcodex_unlink_pull_request", {
    ...common,
    description:
      "Remove the matching agent link from the current thread. This preserves user links and does not change the remote PR.",
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, enabled),
);

const handlers = Effect.gen(function* () {
  const query = yield* ProjectionSnapshotQuery;
  const engine = yield* OrchestrationEngineService;
  const caller = yield* makeProviderCaller;
  const crypto = yield* Crypto.Crypto;
  const update = Effect.fn("PullRequestMcp.update")(function* (
    scope: McpInvocationScope,
    raw: string,
    linked: boolean,
  ) {
    if (!canAccess(scope)) return yield* Effect.fail("The provider session changed.");
    const target = parseChangeRequestUrl(raw);
    if (!target) return yield* Effect.fail("Supply a pull request URL.");
    const url = new URL(raw);
    if (url.username || url.password || url.port)
      return yield* Effect.fail("Use a pull request URL without credentials or a custom port.");
    url.search = "";
    url.hash = "";
    const { threadId } = scope;
    const row = yield* query.getThreadShellById(threadId);
    if (Option.isNone(row) || row.value.archivedAt || row.value.interactionMode === "plan")
      return yield* Effect.fail("Use an active thread outside Plan mode.");
    const thread = row.value;
    const project = yield* query.getProjectShellById(thread.projectId);
    if (
      Option.isNone(project) ||
      project.value.repositoryIdentity?.canonicalKey.toLowerCase() !==
        target.host + "/" + target.repository
    )
      return yield* Effect.fail("The pull request must belong to this project's repository.");
    const source = yield* caller(threadId);
    if (
      !source ||
      source.status !== "running" ||
      source.stopped ||
      source.instanceId !== scope.providerInstanceId ||
      source.turnId !== thread.session?.activeTurnId
    )
      return yield* Effect.fail("Only the current agent turn can change a pull request link.");
    const ref = {
      projectId: thread.projectId,
      repository: target.repository,
      number: target.number,
      url: url.href,
    };
    yield* engine.dispatch(
      {
        type: "thread.meta.update",
        threadId,
        commandId: CommandId.make("server:pr-link:" + (yield* crypto.randomUUIDv4)),
        linkedPullRequest: linked ? ref : null,
      },
      {
        pullRequestCaller: {
          runId: source.runId,
          turnId: source.turnId,
          instanceId: source.instanceId,
          projectRoot: project.value.workspaceRoot,
          isCurrent: (current) =>
            canAccess(scope) &&
            current.projectId === thread.projectId &&
            (linked ||
              (!!current.linkedPullRequest &&
                current.linkedPullRequest.projectId === ref.projectId &&
                matchesLinkedPullRequestUrl(current.linkedPullRequest, ref.url))),
        },
      },
    );
    return { url: ref.url, linked };
  });
  const call =
    (linked: boolean) =>
    ({ url }: { url: string }) =>
      McpInvocationContext.use((scope) =>
        update(scope, url, linked).pipe(
          Effect.mapError((error) =>
            typeof error === "string"
              ? error
              : error._tag === "OrchestrationCommandInvariantError"
                ? error.detail
                : "Could not update the thread link.",
          ),
        ),
      );
  return PullRequestToolkit.of({
    notcodex_link_pull_request: call(true),
    notcodex_unlink_pull_request: call(false),
  });
});
export const PullRequestRegistrationLive = McpServer.toolkit(PullRequestToolkit).pipe(
  Layer.provide(PullRequestToolkit.toLayer(handlers)),
);
