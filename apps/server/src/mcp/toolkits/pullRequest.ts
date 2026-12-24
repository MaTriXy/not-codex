import { CommandId, TrimmedNonEmptyString } from "@notcodex/contracts";
import { parseChangeRequestUrl } from "@notcodex/shared/sourceControl";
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
const batch = {
  ...common,
  parameters: Schema.Struct({
    urls: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(25),
    ),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
  success: Schema.Struct({ urls: Schema.Array(Schema.String), linked: Schema.Boolean }),
};
export const PullRequestToolkit = Toolkit.make(
  Tool.make("notcodex_link_pull_requests", {
    ...batch,
    description:
      "Link up to 25 PR URLs in this project to this thread together. Leave Plan mode first. Remote PRs are unchanged.",
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("notcodex_unlink_pull_requests", {
    ...batch,
    description:
      "Remove matching agent links from this thread together. User links and remote PRs are unchanged.",
  })
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, enabled),
  Tool.make("notcodex_link_pull_request", {
    ...common,
    description:
      "Link a pull request URL from this project to the current thread. This does not change the remote PR. Use notcodex_link_pull_requests for several URLs. Leave Plan mode first.",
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
    rawUrls: readonly string[],
    linked: boolean,
  ) {
    if (!canAccess(scope)) return yield* Effect.fail("The provider session changed.");
    const parsed = new Map<
      number,
      { host: string; repository: string; number: number; url: string }
    >();
    for (const raw of rawUrls) {
      const target = parseChangeRequestUrl(raw);
      if (!target) return yield* Effect.fail("Supply a pull request URL.");
      const url = new URL(raw);
      if (url.username || url.password || url.port)
        return yield* Effect.fail("Use a pull request URL without credentials or a custom port.");
      url.search = "";
      url.hash = "";
      const existing = parsed.get(target.number);
      if (existing && (existing.host !== target.host || existing.repository !== target.repository))
        return yield* Effect.fail("All URLs must belong to one repository.");
      parsed.set(target.number, { ...target, url: url.href });
    }
    const targets = [...parsed.values()];
    const { threadId } = scope;
    const row = yield* query.getThreadShellById(threadId);
    if (Option.isNone(row) || row.value.archivedAt || row.value.interactionMode === "plan")
      return yield* Effect.fail("Use an active thread outside Plan mode.");
    const thread = row.value;
    const project = yield* query.getProjectShellById(thread.projectId);
    if (
      Option.isNone(project) ||
      targets.some(
        (target) =>
          project.value.repositoryIdentity?.canonicalKey.toLowerCase() !==
          target.host + "/" + target.repository,
      )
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
    yield* engine.dispatch(
      {
        type: "thread.meta.update",
        threadId,
        commandId: CommandId.make("server:pr-link:" + (yield* crypto.randomUUIDv4)),
        pullRequestLinks: {
          action: linked ? "link" : "unlink",
          targets: targets.map(({ repository, number, url }) => ({
            projectId: thread.projectId,
            repository,
            number,
            url,
          })),
        },
      },
      {
        pullRequestCaller: {
          runId: source.runId,
          turnId: source.turnId,
          instanceId: source.instanceId,
          projectRoot: project.value.workspaceRoot,
          isCurrent: (current) => canAccess(scope) && current.projectId === thread.projectId,
        },
      },
    );
    return { urls: targets.map((target) => target.url), linked };
  });
  const call =
    (linked: boolean) =>
    ({ urls }: { urls: readonly string[] }) =>
      McpInvocationContext.use((scope) =>
        update(scope, urls, linked).pipe(
          Effect.mapError((error) =>
            typeof error === "string"
              ? error
              : error._tag === "OrchestrationCommandInvariantError"
                ? error.detail
                : "Could not update the thread link.",
          ),
        ),
      );
  const single =
    (linked: boolean) =>
    ({ url }: { url: string }) =>
      call(linked)({ urls: [url] }).pipe(
        Effect.map((result) => ({ url: result.urls[0]!, linked })),
      );
  return PullRequestToolkit.of({
    notcodex_link_pull_request: single(true),
    notcodex_unlink_pull_request: single(false),
    notcodex_link_pull_requests: call(true),
    notcodex_unlink_pull_requests: call(false),
  });
});
export const PullRequestRegistrationLive = McpServer.toolkit(PullRequestToolkit).pipe(
  Layer.provide(PullRequestToolkit.toLayer(handlers)),
);
