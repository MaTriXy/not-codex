import { ServerSettingsService } from "../serverSettings.ts";
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import { PeerLinks } from "../peer/PeerLinks.ts";
import {
  EnvironmentId,
  ProviderDriverKind,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/unstable/ai";
import { HttpBody, HttpClient, HttpRouter, HttpServerResponse } from "effect/unstable/http";

import * as Option from "effect/Option";
import { ProjectId, type OrchestrationThreadShell } from "@notcodex/contracts";
import { ThreadOrganizationRegistrationLive } from "./toolkits/orchestrator/organize.ts";
import { ThreadSettlementService } from "../orchestration-v2/ThreadSettlementService.ts";
import { DelegatedTaskRegistrationLive } from "./toolkits/orchestrator/tasks.ts";
import { makeProviderRegistryLayer } from "../provider/testUtils/providerRegistryMock.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { WorktreeRegistrationLive } from "./toolkits/worktree.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { PullRequestRegistrationLive } from "./toolkits/pullRequest.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { layerTest as configLayerTest } from "../config.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpProviderSession from "./McpProviderSession.ts";
import { BackgroundWaitRegistrationLive } from "./toolkits/orchestrator/backgroundWait.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";

const environmentId = EnvironmentId.make("environment-mcp-test");
const threadId = ThreadId.make("thread-mcp-test");
const tabId = PreviewTabId.make("tab-mcp-test");
const alternateTabId = PreviewTabId.make("tab-mcp-alternate");
const invocation = {
  environmentId,
  threadId,
  providerSessionId: "provider-session-mcp-test",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  initializePayload: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
const TestLayer = McpHttpServer.PreviewToolkitRegistrationLive.pipe(
  Layer.provideMerge(McpServer.McpServer.layer),
  Layer.provideMerge(PreviewAutomationBroker.layer.pipe(Layer.provide(NodeServices.layer))),
);

it.effect("routes background_wait only to the current authenticated provider process", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const tool = server.tools.find((entry) => entry.tool.name === "background_wait");
    expect(tool?.tool.annotations?.readOnlyHint).toBe(true);
    expect(tool?.tool._meta?.["anthropic/alwaysLoad"]).toBe(true);
    const config = {
      ...invocation,
      endpoint: "http://localhost/mcp",
      authorizationHeader: "Bearer test",
    };
    const call = (args: Record<string, unknown>, scope = invocation) =>
      server
        .callTool({ name: "background_wait", arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const request = { taskIds: ["build"] };
    expect((yield* call(request)).isError).toBe(true);
    McpProviderSession.setMcpProviderSession(config);
    let calls = 0;
    const unbind = McpProviderSession.bindBackgroundWait(config, (input) => {
      calls++;
      return Effect.succeed({ matched: input.taskIds, unmatched: [] });
    });
    for (const invalid of [
      { taskIds: [] },
      { taskIds: ["  "] },
      { taskIds: Array(21).fill("a") },
      { taskId: "a" },
      { ...request, waiting: "false" },
    ]) {
      expect((yield* call(invalid)).isError).toBe(true);
    }
    for (const other of [
      { providerSessionId: "old" },
      { threadId: ThreadId.make("other") },
      { environmentId: EnvironmentId.make("other") },
      { providerInstanceId: ProviderInstanceId.make("other") },
    ]) {
      expect((yield* call(request, { ...invocation, ...other })).isError).toBe(true);
    }
    expect(calls).toBe(0);
    expect((yield* call(request)).structuredContent).toEqual({ matched: ["build"], unmatched: [] });
    McpProviderSession.setMcpProviderSession({ ...config, providerSessionId: "next" });
    unbind();
    expect((yield* call(request)).isError).toBe(true);
    expect(calls).toBe(1);
  }).pipe(
    Effect.provide(
      BackgroundWaitRegistrationLive.pipe(Layer.provideMerge(McpServer.McpServer.layer)),
    ),
    Effect.ensuring(Effect.sync(() => McpProviderSession.clearMcpProviderSession(threadId))),
  ),
);

it.effect(
  "scopes PR and worktree tools to the current session and forbids supervised setup",
  () => {
    const scope = { ...invocation, capabilities: new Set(["worktree", "pullRequest"] as const) };
    const now = "2026-01-01T00:00:00.000Z";
    const projectId = ProjectId.make("project");
    let shell: OrchestrationThreadShell = {
      id: threadId,
      projectId,
      title: "Current thread",
      modelSelection: { instanceId: scope.providerInstanceId, model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: "main",
      worktreePath: null,
      latestTurn: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      session: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    };
    const reads: string[] = [];
    const services = Layer.mergeAll(
      configLayerTest("/repo", { prefix: "notcodex-worktree-" }),
      Layer.mock(ProjectionSnapshotQuery)({
        getThreadShellById: (id) =>
          Effect.sync(() => {
            reads.push(id);
            return Option.some(shell);
          }),
        getProjectShellById: (id) =>
          Effect.succeed(
            Option.some({
              id,
              title: "Project",
              workspaceRoot: "/repo",
              defaultModelSelection: null,
              scripts: [],
              createdAt: now,
              updatedAt: now,
            }),
          ),
      }),
      Layer.mock(GitWorkflowService)({
        listRefs: (input) =>
          Effect.sync(() => {
            reads.push(input.cwd);
            return {
              refs: [],
              isRepo: true,
              hasPrimaryRemote: false,
              nextCursor: null,
              totalCount: 0,
            };
          }),
      }),
      Layer.mock(ProjectSetupScriptRunner)({}),
      makeProviderRegistryLayer(),
      Layer.mock(ProviderService)({}),
      Layer.mock(PullRequestService)({}),
      Layer.mock(OrchestrationEngineService)({}),
      Layer.mock(ThreadSettlementService)({
        organize: (_, input) =>
          input.action === "archive"
            ? Effect.succeed({ archivesWhenTurnEnds: true as const })
            : Effect.fail("unsupported"),
      }),
      Layer.mock(VcsStatusBroadcaster)({}),
      ServerSettingsService.layerTest(),
      SqlitePersistenceMemory,
    );
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const handoff = server.tools.find(({ tool }) => tool.name === "notcodex_worktree_handoff");
      expect(handoff?.tool.annotations?.destructiveHint).toBe(true);
      expect(handoff?.tool.inputSchema.properties).not.toHaveProperty("continuationPrompt");
      const call = (
        name: string,
        args: Record<string, unknown>,
        current: McpInvocationContext.McpInvocationScope = scope,
      ) =>
        server
          .callTool({ name: "notcodex_worktree_" + name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, current),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const link = (
        args: Record<string, unknown>,
        current: McpInvocationContext.McpInvocationScope = scope,
      ) =>
        server
          .callTool({ name: "notcodex_link_pull_request", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, current),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const listPrs = (
        args: Record<string, unknown>,
        current: McpInvocationContext.McpInvocationScope = scope,
      ) =>
        server
          .callTool({ name: "notcodex_list_thread_pull_requests", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, current),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const url = "https://github.com/owner/project/pull/42";
      const config = {
        ...scope,
        endpoint: "http://localhost/mcp",
        authorizationHeader: "Bearer test",
      };
      McpProviderSession.setMcpProviderSession(config);
      const delegate = (
        args: Record<string, unknown>,
        current: McpInvocationContext.McpInvocationScope,
        name = "delegate_task",
      ) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, current),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      expect((yield* delegate({ task: "Check" }, scope)).isError).toBe(true);
      const enabledScope = { ...scope, capabilities: new Set(["delegation"] as const) };
      const organize = (args: Record<string, unknown>) =>
        delegate(
          args,
          { ...scope, capabilities: new Set(["threadOrganization"] as const) },
          "notcodex_thread_organize",
        );
      expect((yield* organize({ action: "archive" })).structuredContent).toEqual({
        archivesWhenTurnEnds: true,
      });
      expect((yield* organize({ action: "delete" })).isError).toBe(true);
      expect((yield* organize({ action: "archive", force: true })).isError).toBe(true);
      expect(
        (yield* delegate({ threadId, message: "Follow up" }, scope, "notcodex_thread_send"))
          .isError,
      ).toBe(true);
      for (const extra of [
        { runtimeMode: "full-access" },
        { environmentId: 42 },
        { mode: "invalid" },
      ])
        expect(
          (yield* delegate(
            { threadId, message: "Follow up", ...extra },
            enabledScope,
            "notcodex_thread_send",
          )).isError,
        ).toBe(true);
      expect((yield* delegate({}, scope, "orchestrator_capabilities")).isError).toBe(true);
      expect(
        (yield* delegate({ environmentId: "remote" }, scope, "orchestrator_capabilities")).isError,
      ).toBe(true);
      expect(
        (yield* delegate({ task: "Check", target: { options: { fast: 42 } } }, enabledScope))
          .isError,
      ).toBe(true);
      expect(
        (yield* delegate({ action: "list", threadId }, scope, "notcodex_pending_request")).isError,
      ).toBe(true);
      expect(
        (yield* delegate(
          { action: "respond", threadId, requestId: "approval", decision: "allow" },
          enabledScope,
          "notcodex_pending_request",
        )).isError,
      ).toBe(true);
      for (const target of [{ unknown: "field" }, '{"extra":true}']) {
        expect((yield* delegate({ task: "Check", target }, enabledScope)).isError).toBe(true);
      }
      expect(reads).toEqual([]);
      expect(
        (yield* delegate({ task: "Check", target: '{"model":"gpt-5"}' }, enabledScope)).isError,
      ).toBe(true);
      expect(reads.splice(0)).toEqual([threadId]);
      // A linked address is valid. It still requires a live parent session.
      for (const current of [scope, enabledScope]) {
        expect(
          (yield* delegate(
            { threadId: "peer-task-child", environmentId: "remote", message: "Check again" },
            current,
            "notcodex_thread_send",
          )).isError,
        ).toBe(true);
        expect(reads.splice(0)).toEqual(current === enabledScope ? [threadId] : []);
      }
      expect(
        (yield* delegate(
          { threadId, message: "Check again" },
          enabledScope,
          "notcodex_thread_send",
        )).isError,
      ).toBe(true);
      expect(reads.splice(0)).toEqual([threadId]);

      for (const unauthorized of [
        invocation,
        { ...scope, providerSessionId: "old" },
        { ...scope, environmentId: EnvironmentId.make("another") },
      ]) {
        expect((yield* call("list", {}, unauthorized)).isError).toBe(true);
        expect((yield* link({ url }, unauthorized)).isError).toBe(true);
        expect((yield* listPrs({}, unauthorized)).isError).toBe(true);
      }
      for (const invalid of [
        { url, threadId: "other" },
        { url: "not a URL" },
        { url: "https://user@github.com/owner/project/pull/42" },
      ])
        expect((yield* link(invalid)).isError).toBe(true);
      for (const invalid of [
        { branch: "-b" },
        { branch: "../elsewhere" },
        { branch: "feature", path: "/other" },
        { branch: "feature", threadId: "other" },
        { branch: "feature", continuationPrompt: "Replace the user request." },
      ])
        expect((yield* call("handoff", invalid)).isError).toBe(true);
      expect((yield* listPrs({ threadId: "other" })).isError).toBe(true);
      for (const args of [
        {},
        { states: [] },
        { states: ["invalid"] },
        { urls: [url], states: ["closed"] },
      ]) {
        const response = yield* server
          .callTool({ name: "notcodex_unlink_pull_requests", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
        expect(response.isError).toBe(true);
      }
      expect(reads).toEqual([]);
      expect((yield* call("list", { cwd: "/other" })).structuredContent).toMatchObject({
        isRepo: true,
      });
      expect(reads).toEqual([threadId, "/repo"]);
      const denied = yield* call("handoff", { branch: "feature", startFromOrigin: true });
      expect(denied.isError).toBe(true);
      expect(denied.content).toContainEqual(
        expect.objectContaining({ type: "text", text: expect.stringContaining("Full access") }),
      );
      expect(reads.splice(0)).toEqual([threadId, "/repo", threadId]);
      shell = {
        ...shell,
        session: {
          threadId,
          providerInstanceId: scope.providerInstanceId,
          providerName: "codex",
          activeTurnId: null,
          status: "ready",
          runtimeMode: "approval-required",
          lastError: null,
          updatedAt: now,
        },
      };
      const catalog = yield* delegate(
        { search: "codex" },
        enabledScope,
        "orchestrator_capabilities",
      );
      expect(catalog.isError).not.toBe(true);
      expect(catalog.structuredContent).toMatchObject({
        parentThreadId: threadId,
        inheritedModel: "gpt-5",
        providers: [],
      });
      expect(reads.splice(0)).toEqual([threadId, threadId]);
      const links = yield* delegate({}, enabledScope, "notcodex_environment_links");
      expect(links.structuredContent).toMatchObject({
        links: [{ environmentId: "remote", status: "reachable", access: "full-access" }],
      });
      expect(links.structuredContent).not.toHaveProperty("links.0.urls");
      const peer = yield* delegate(
        { environmentId: "remote" },
        enabledScope,
        "orchestrator_capabilities",
      );
      expect(peer.structuredContent).toMatchObject({
        environmentId: "remote",
        providers: [{ runtimeModes: ["approval-required"] }],
      });
      expect(reads.splice(0)).toEqual([threadId, threadId, threadId, threadId]);
      McpProviderSession.setMcpProviderSession({ ...config, providerSessionId: "next" });
      expect((yield* delegate({}, enabledScope, "notcodex_environment_links")).isError).toBe(true);
      expect((yield* call("list", {})).isError).toBe(true);
      expect((yield* link({ url })).isError).toBe(true);
      expect(reads).toEqual([]);
      expect((yield* listPrs({})).isError).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ThreadOrganizationRegistrationLive,
          WorktreeRegistrationLive,
          PullRequestRegistrationLive,
          DelegatedTaskRegistrationLive.pipe(
            Layer.provide(
              Layer.mock(PeerLinks)({
                list: Effect.succeed([
                  {
                    environmentId: EnvironmentId.make("remote"),
                    label: "Other machine",
                    status: "reachable",
                    access: "full-access",
                    urls: ["https://private.example"],
                    linkedAt: DateTime.makeUnsafe(0),
                    expiresAt: DateTime.makeUnsafe(2000),
                    lastReachedAt: null,
                    lastError: null,
                  },
                ]),
                inspect: (id) =>
                  Effect.succeed({
                    environmentId: id,
                    label: "Other machine",
                    access: "full-access",
                    projects: [],
                    remoteDelegation: false,
                    providers: [
                      {
                        providerInstanceId: ProviderInstanceId.make("codex"),
                        driverKind: ProviderDriverKind.make("codex"),
                        displayName: null,
                        models: [],
                        runtimeModes: ["approval-required", "full-access"],
                        canRunChildTask: false,
                        canRunCrossProviderChildTask: false,
                        constraints: [],
                      },
                    ],
                  }),
              }),
            ),
          ),
        ).pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(services),
          Layer.provide(NodeServices.layer),
        ),
      ),
      Effect.ensuring(Effect.sync(() => McpProviderSession.clearMcpProviderSession(threadId))),
    );
  },
);

it("normalizes empty successful notification responses to accepted", () => {
  const notificationResponse = McpHttpServer.normalizeMcpHttpResponse(
    HttpServerResponse.text("", { status: 200, contentType: "application/json" }),
  );
  expect(notificationResponse.status).toBe(202);

  const resultResponse = McpHttpServer.normalizeMcpHttpResponse(
    HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id: 1, result: {} }),
  );
  expect(resultResponse.status).toBe(200);
});

it.effect("returns bounded structural preview snapshot failures", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const events = yield* broker.connect({
        clientId: "mcp-failure-client",
        environmentId,
      });
      yield* Stream.runForEach(events, (event) =>
        event.type === "connected"
          ? Effect.void
          : broker.respond({
              clientId: "mcp-failure-client",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: false,
              error: {
                _tag: "PreviewAutomationExecutionError",
                message: "sensitive renderer failure",
                detail: { consoleOutput: "sensitive browser output" },
              },
            }),
      ).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      const snapshot = yield* server
        .callTool({ name: "preview_snapshot", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

      expect(snapshot.isError).toBe(true);
      expect(snapshot.content).toEqual([{ type: "text", text: "Preview snapshot failed." }]);
      expect(snapshot.structuredContent).toEqual({
        error: {
          _tag: "PreviewAutomationExecutionError",
          operation: "snapshot",
          failureCount: 1,
        },
      });
    }),
  ).pipe(Effect.provide(TestLayer)),
);

it.effect("terminates HTTP MCP sessions with DELETE", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const serverLayer = McpServer.layerHttp({
        name: "MCP termination test",
        version: "1.0.0",
        path: "/mcp",
      });
      yield* HttpRouter.serve(serverLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.build);
      const httpClient = yield* HttpClient.HttpClient;

      const initializeResponse = yield* httpClient.post("/mcp", {
        headers: { accept: "application/json, text/event-stream" },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mcp-test","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      const sessionId = initializeResponse.headers["mcp-session-id"];
      expect(initializeResponse.status).toBe(200);
      expect(sessionId).not.toBeNull();

      const missingSessionResponse = yield* httpClient.del("/mcp");
      expect(missingSessionResponse.status).toBe(400);

      const unknownSessionResponse = yield* httpClient.del("/mcp", {
        headers: { "mcp-session-id": "unknown-session" },
      });
      expect(unknownSessionResponse.status).toBe(404);

      const terminateResponse = yield* httpClient.del("/mcp", {
        headers: { "mcp-session-id": sessionId! },
      });
      expect(terminateResponse.status).toBe(204);

      const reusedSessionResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-session-id": sessionId!,
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":2,"method":"ping","params":{}}`,
          "application/json",
        ),
      });
      expect(reusedSessionResponse.status).toBe(404);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("registers annotated tools and preserves authenticated request context", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const routedRequests: Array<{
        readonly operation: string;
        readonly tabId?: string | undefined;
      }> = [];
      const events = yield* broker.connect({
        clientId: "mcp-test-client",
        environmentId,
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Effect.void;
        routedRequests.push(event.request);
        return broker.respond({
          clientId: "mcp-test-client",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result:
            event.request.operation === "snapshot"
              ? {
                  url: "http://example.test/",
                  title: "Example",
                  loading: false,
                  visibleText: "Example",
                  interactiveElements: [],
                  accessibilityTree: {},
                  consoleEntries: [],
                  networkEntries: [],
                  actionTimeline: [],
                  screenshot: {
                    mimeType: "image/png",
                    data: Buffer.from("png").toString("base64"),
                    width: 10,
                    height: 5,
                  },
                }
              : event.request.operation === "press"
                ? undefined
                : {
                    available: true,
                    visible: true,
                    tabId,
                    url: "http://example.test/",
                    title: "Example",
                    loading: false,
                  },
        });
      }).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      const statusTool = server.tools.find(({ tool }) => tool.name === "preview_status");
      expect(statusTool?.tool.annotations?.readOnlyHint).toBe(true);
      expect(statusTool?.tool.annotations?.idempotentHint).toBe(true);
      expect(statusTool?.tool.annotations?.destructiveHint).toBe(false);

      const snapshotTool = server.tools.find(({ tool }) => tool.name === "preview_snapshot");
      expect(snapshotTool?.tool.annotations?.readOnlyHint).toBe(true);
      expect(snapshotTool?.tool.annotations?.idempotentHint).toBe(true);
      expect(snapshotTool?.tool.annotations?.openWorldHint).toBe(true);

      const clickTool = server.tools.find(({ tool }) => tool.name === "preview_click");
      expect(clickTool?.tool.annotations?.readOnlyHint).toBe(false);
      expect(clickTool?.tool.annotations?.destructiveHint).toBe(true);
      expect(clickTool?.tool.annotations?.openWorldHint).toBe(true);
      const navigateTool = server.tools.find(({ tool }) => tool.name === "preview_navigate");
      expect(navigateTool?.tool.annotations?.destructiveHint).toBe(false);
      expect(navigateTool?.tool.annotations?.openWorldHint).toBe(true);

      const status = yield* server
        .callTool({ name: "preview_status", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(status.isError).toBe(false);
      expect(status.structuredContent).toMatchObject({
        available: true,
        tabId,
      });

      const malformed = yield* server
        .callTool({ name: "preview_click", arguments: { selector: "" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(malformed.isError).toBe(true);

      const snapshot = yield* server
        .callTool({ name: "preview_snapshot", arguments: { tabId: alternateTabId } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(snapshot.isError).toBe(false);
      expect(snapshot.content.some((content) => content.type === "image")).toBe(true);
      expect(snapshot.structuredContent).toMatchObject({
        screenshot: { mimeType: "image/png", width: 10, height: 5 },
      });
      expect(routedRequests.find(({ operation }) => operation === "snapshot")?.tabId).toBe(
        alternateTabId,
      );

      const actionRequests = [
        { name: "preview_click", arguments: { x: 10, y: 10 } },
        { name: "preview_type", arguments: { text: "Hello" } },
        { name: "preview_press", arguments: { key: "Enter" } },
        { name: "preview_scroll", arguments: { deltaY: 100 } },
        { name: "preview_wait_for", arguments: { text: "Example" } },
      ];
      for (const request of actionRequests) {
        const result = yield* server
          .callTool(request)
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
        expect(result.isError).toBe(false);
        expect(result.structuredContent).toEqual({});
        expect(result.content).toEqual([{ type: "text", text: "{}" }]);
      }
    }),
  ).pipe(Effect.provide(TestLayer)),
);
