import { CommandId, TrimmedNonEmptyString, PullRequestState } from "@notcodex/contracts";
import { threadPullRequests, parseChangeRequestUrl } from "@notcodex/shared/sourceControl";
import {
  pullRequestDetailToVcsStatus,
  resolveThreadPullRequestChains,
} from "@notcodex/shared/threadPullRequests";
import { PullRequestService } from "../../pullRequest/PullRequestService.ts";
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
  Tool.make("notcodex_list_thread_pull_requests", {
    dependencies: [McpInvocationContext],
    description:
      "List PRs linked to this thread in the current repository. Show stacks from bottom to top. A null state means the status could not be read.",
    parameters: Schema.Struct({
      states: Schema.optionalKey(Schema.Array(PullRequestState)),
    }).annotate({ parseOptions: { onExcessProperty: "error" } }),
    success: Schema.Struct({
      pullRequests: Schema.Array(
        Schema.Struct({
          number: Schema.Int,
          repository: Schema.String,
          url: Schema.String,
          source: Schema.Literals(["manual", "agent"]),
          state: Schema.NullOr(PullRequestState),
          title: Schema.NullOr(Schema.String),
          headBranch: Schema.NullOr(Schema.String),
          baseBranch: Schema.NullOr(Schema.String),
          stack: Schema.NullOr(
            Schema.Struct({
              kind: Schema.Literals(["native", "derived"]),
              position: Schema.Int,
              size: Schema.Int,
            }),
          ),
        }),
      ),
      chains: Schema.Array(
        Schema.Struct({
          kind: Schema.Literals(["native", "derived"]),
          numbers: Schema.Array(Schema.Int),
        }),
      ),
    }),
    failure: Schema.String,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, enabled),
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
    parameters: Schema.Struct({
      urls: Schema.optionalKey(batch.parameters.fields.urls),
      states: Schema.optionalKey(Schema.Array(PullRequestState).check(Schema.isMinLength(1))),
    }).annotate({ parseOptions: { onExcessProperty: "error" } }),
    description:
      "Supply either urls or states. Remove matching agent links together. State filters skip unknown statuses. User links and remote PRs are unchanged.",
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
  const pullRequests = yield* PullRequestService;
  const list = Effect.fn("PullRequestMcp.list")(function* (
    scope: McpInvocationScope,
    states: readonly PullRequestState[] | undefined,
  ) {
    if (!canAccess(scope)) return yield* Effect.fail("The provider session changed.");
    const row = yield* query.getThreadShellById(scope.threadId);
    if (Option.isNone(row) || row.value.archivedAt)
      return yield* Effect.fail("Use an active thread.");
    const thread = row.value;
    const turnId = thread.session?.activeTurnId;
    if (!turnId || thread.session?.providerInstanceId !== scope.providerInstanceId)
      return yield* Effect.fail("Only the current agent turn can read linked pull requests.");
    const project = yield* query.getProjectShellById(thread.projectId);
    const key = Option.isSome(project)
      ? project.value.repositoryIdentity?.canonicalKey.toLowerCase()
      : undefined;
    const links = threadPullRequests(thread).filter((link) => {
      const ref = parseChangeRequestUrl(link.url);
      if (
        !ref ||
        link.projectId !== thread.projectId ||
        link.number !== ref.number ||
        key !== ref.host + "/" + ref.repository
      )
        return false;
      const url = new URL(link.url);
      return !url.username && !url.password && !url.port;
    });
    const statuses = yield* Effect.forEach(
      links,
      (link) =>
        Effect.suspend(() =>
          canAccess(scope)
            ? pullRequests
                .detail({
                  projectId: thread.projectId,
                  repository: link.repository,
                  number: link.number,
                })
                .pipe(
                  Effect.map(pullRequestDetailToVcsStatus),
                  Effect.orElseSucceed(() => null),
                )
            : Effect.succeed(null),
        ),
      { concurrency: 3 },
    );
    const current = yield* query.getThreadShellById(scope.threadId);
    if (
      !canAccess(scope) ||
      Option.isNone(current) ||
      current.value.archivedAt ||
      current.value.projectId !== thread.projectId ||
      current.value.session?.activeTurnId !== turnId
    )
      return yield* Effect.fail("The provider session or project changed.");
    const chains = resolveThreadPullRequestChains(links, statuses);
    const items = chains
      .flatMap(({ kind, layers }) =>
        layers.map(({ link, status, depth }) => {
          const url = new URL(link.url);
          url.hash = "";
          url.search = "";
          return {
            number: link.number,
            repository: link.repository,
            url: url.href,
            source: link.source ?? ("manual" as const),
            title: status?.title ?? null,
            state: status?.state ?? null,
            headBranch: status?.headRef ?? null,
            baseBranch: status?.baseRef ?? null,
            stack: layers.length > 1 ? { kind, position: depth + 1, size: layers.length } : null,
          };
        }),
      )
      .filter((item) => !states?.length || states.includes(item.state ?? "open"));
    const included = new Set(items.map((item) => item.number));
    return {
      turnId,
      pullRequests: items,
      chains: chains
        .filter(
          (chain) =>
            chain.layers.length > 1 && chain.layers.some(({ link }) => included.has(link.number)),
        )
        .map(({ kind, layers }) => ({ kind, numbers: layers.map(({ link }) => link.number) })),
    };
  });

  const update = Effect.fn("PullRequestMcp.update")(function* (
    scope: McpInvocationScope,
    rawUrls: readonly string[],
    linked: boolean,
    expectedTurn?: string,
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
      (expectedTurn !== undefined && source.turnId !== expectedTurn) ||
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
    ({ urls, expectedTurn }: { urls: readonly string[]; expectedTurn?: string }) =>
      McpInvocationContext.use((scope) =>
        update(scope, urls, linked, expectedTurn).pipe(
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
  const read = (states: readonly PullRequestState[] | undefined) =>
    McpInvocationContext.use((scope) =>
      list(scope, states).pipe(
        Effect.mapError((error) =>
          typeof error === "string" ? error : "Could not read this thread's pull requests.",
        ),
      ),
    );
  return PullRequestToolkit.of({
    notcodex_list_thread_pull_requests: ({ states }) =>
      read(states).pipe(Effect.map(({ pullRequests, chains }) => ({ pullRequests, chains }))),
    notcodex_link_pull_request: single(true),
    notcodex_unlink_pull_request: single(false),
    notcodex_link_pull_requests: call(true),
    notcodex_unlink_pull_requests: ({ urls, states }) => {
      if (urls && !states) return call(false)({ urls });
      if (!states || urls) return Effect.fail("Supply either urls or states.");
      return read(states).pipe(
        Effect.flatMap(({ pullRequests, turnId }) => {
          const matches = pullRequests
            .filter((item) => item.source === "agent" && item.state !== null)
            .map((item) => item.url);
          if (!matches.length) return Effect.succeed({ urls: matches, linked: false });
          return call(false)({ urls: matches, expectedTurn: turnId });
        }),
      );
    },
  });
});
export const PullRequestRegistrationLive = McpServer.toolkit(PullRequestToolkit).pipe(
  Layer.provide(PullRequestToolkit.toLayer(handlers)),
);
