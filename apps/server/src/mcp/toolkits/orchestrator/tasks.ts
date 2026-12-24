import { makeRemoteDelegation } from "../../../peer/RemoteDelegation.ts";
import { RemoteResult } from "../../../peer/TaskProtocol.ts";
import { PeerLinks } from "../../../peer/PeerLinks.ts";
import * as DateTime from "effect/DateTime";
import {
  EnvironmentId,
  PeerLinkSummary,
  PeerLinkError,
  TrimmedNonEmptyString,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/unstable/ai";
import {
  DelegateInput,
  ThreadSendInput,
  DelegatedTaskError,
  makeDelegatedTasks,
  taskAccess,
} from "../../../orchestration-v2/DelegatedTasks.ts";
import {
  PendingRequestInput,
  PendingRequestResult,
} from "../../../orchestration-v2/DelegatedQuestions.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

import {
  CapabilityInput,
  CapabilityResult,
  PeerCapabilities,
  allowedModes,
} from "../../../orchestration-v2/DelegationCatalog.ts";

const common = {
  dependencies: [McpInvocationContext],
  success: RemoteResult,
  failure: Schema.String,
};
const taskRef = Schema.Struct({ taskId: TrimmedNonEmptyString }).annotate({
  parseOptions: { onExcessProperty: "error" },
});
export const DelegatedTaskToolkit = Toolkit.make(
  Tool.make("notcodex_environment_links", {
    ...common,
    description:
      "List linked Not Codex environments and their current status. Use environmentId with orchestrator_capabilities to inspect one.",
    parameters: Schema.Struct({}).annotate({ parseOptions: { onExcessProperty: "error" } }),
    success: Schema.Struct({
      environmentId: EnvironmentId,
      links: Schema.Array(
        Schema.Struct({
          environmentId: EnvironmentId,
          label: Schema.String,
          status: PeerLinkSummary.fields.status,
          access: PeerLinkSummary.fields.access,
          expiresAt: Schema.String,
          lastError: Schema.NullOr(Schema.String),
        }),
      ),
      notListed: Schema.String,
    }),
  })
    .annotate(Tool.Title, "List linked environments")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("orchestrator_capabilities", {
    ...common,
    description:
      "List local provider instances, model IDs, options and permitted runtime modes for delegate_task. Pass an environmentId from notcodex_environment_links to inspect that environment and its projects. Use search to find more models. Set refresh to recheck provider health and models.",
    parameters: Schema.Struct({
      ...CapabilityInput.fields,
      environmentId: Schema.optionalKey(EnvironmentId),
    }).annotate({ parseOptions: { onExcessProperty: "error" } }),
    success: Schema.Union([CapabilityResult, PeerCapabilities]),
  })
    .annotate(Tool.Title, "List delegation capabilities")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("delegate_task", {
    ...common,
    description:
      "Start a child with only the task and no parent messages. For remote work, select target.environmentId and target.projectId from orchestrator_capabilities only when remoteDelegation is true. Review approvals on the receiving server. For follow-ups pass environmentId and childThreadId to notcodex_thread_send. Use only when the user requests delegation. Avoid secrets. Shared uses the current checkout. Worktree starts from the committed HEAD. Pass a unique clientRequestId for retries. Supervised modes can pause for approval. Wait mode returns on completion, input or timeout (45 seconds maximum). On timeout the child continues. Async or timed-out tasks notify this thread when done. Reading a completed result with task_status acknowledges it. Use orchestrator_capabilities for provider and model choices. Select target.providerInstanceId or target.driverKind. Pass target.options as a map of option IDs to values. Local tasks inherit options on the same model. Other models use matching saved project or server defaults. An empty map clears options. Keep the taskId for task_status or task_cancel. Use notcodex_thread_send with childThreadId for a follow-up.",
    parameters: DelegateInput,
  })
    .annotate(Tool.Title, "Delegate a task")
    .annotate(Tool.Destructive, true)
    .annotate(Tool.OpenWorld, true)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("notcodex_thread_send", {
    ...common,
    description:
      "Send new instructions to your own child. Pass childThreadId as threadId. Include environmentId for a linked child. Auto and steer guide a running turn when possible. Both queue during startup or start a new turn after you read the last result. Use queue for a separate turn. Restart requires a running turn and replaces its attempt. Steered and restarted sends keep the current taskId. Set freshContext to start a separate session without prior context. It always uses a new turn. For steers, read is true only after provider confirmation. Retry with the same ID to check. Check task_status for results. Reuse clientRequestId only to retry the same message. Keep secrets out.",
    parameters: ThreadSendInput,
  })
    .annotate(Tool.Title, "Follow up on a delegated task")
    .annotate(Tool.Destructive, true)
    .annotate(Tool.OpenWorld, true)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("notcodex_pending_request", {
    ...common,
    description:
      "List, read or answer open questions in a child you delegated. Use the child threadId and include environmentId for a linked task. Read by requestId. For respond, key answers by each question ID. Answer only from the task or explicit user instructions. Ask the user when unsure. Never send secrets. This tool cannot approve permissions.",
    parameters: PendingRequestInput,
    success: PendingRequestResult,
  })
    .annotate(Tool.Title, "Handle a delegated question")
    .annotate(Tool.Destructive, true)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("task_status", {
    ...common,
    description:
      "Check one task launched by this thread. Reading a completed result acknowledges it. Use notcodex_pending_request with childThreadId and pendingQuestionRequestIds for questions. Approvals require the user.",
    parameters: taskRef,
  })
    .annotate(Tool.Title, "Check a delegated task")
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
  Tool.make("task_cancel", {
    ...common,
    description:
      "Cancel a queued task by ID or stop an active task and its parent-queued follow-ups. User messages and edits remain independent.",
    parameters: taskRef,
  })
    .annotate(Tool.Title, "Cancel a delegated task")
    .annotate(Tool.Destructive, true)
    .annotate(Tool.Idempotent, true)
    .annotate(McpSchema.EnabledWhen, taskAccess.enabled),
);
const isTaskError = Schema.is(DelegatedTaskError);
const isLinkError = Schema.is(PeerLinkError);
const handlers = Effect.gen(function* () {
  const links = yield* PeerLinks;
  const tasks = yield* makeDelegatedTasks;
  const remote = yield* makeRemoteDelegation;
  const failure = (cause: unknown) =>
    isTaskError(cause) || isLinkError(cause)
      ? cause.message
      : "The delegated task could not be updated.";
  return DelegatedTaskToolkit.of({
    notcodex_environment_links: () =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          yield* tasks.discoveryParent(scope);
          const rows = yield* links.list;
          yield* tasks.discoveryParent(scope);
          return {
            environmentId: scope.environmentId,
            links: rows.map(({ environmentId, label, status, access, expiresAt, lastError }) => ({
              environmentId,
              label,
              status,
              access,
              expiresAt: DateTime.formatIso(expiresAt),
              lastError,
            })),
            notListed: "Ask the user to link the machine with notcodex environment link.",
          };
        }),
      ).pipe(Effect.mapError(failure)),
    orchestrator_capabilities: ({ environmentId, ...input }) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (!environmentId || environmentId === scope.environmentId)
            return yield* tasks.capabilities(scope, input);
          yield* tasks.discoveryParent(scope);
          const { clientId: _, ...remote } = yield* links.inspect(environmentId, input);
          const parent = yield* tasks.discoveryParent(scope);
          const modes = allowedModes(parent.runtimeMode, parent.session!.runtimeMode);
          return {
            ...remote,
            providers: remote.providers.map((p) => ({
              ...p,
              runtimeModes: p.runtimeModes.filter((mode) => modes.includes(mode)),
            })),
          };
        }),
      ).pipe(Effect.mapError(failure)),
    delegate_task: (input) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (input.target?.environmentId) return yield* remote.delegate(tasks, scope, input);
          return yield* tasks.delegate(scope, input);
        }),
      ).pipe(Effect.mapError(failure)),
    notcodex_thread_send: (input) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (
            (input.environmentId && input.environmentId !== scope.environmentId) ||
            input.threadId.startsWith("peer-task-")
          )
            return yield* remote.send(tasks, scope, input);
          return yield* tasks.send(scope, input);
        }),
      ).pipe(Effect.mapError(failure)),
    notcodex_pending_request: (input) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (
            (input.environmentId && input.environmentId !== scope.environmentId) ||
            input.threadId.startsWith("peer-task-")
          )
            return yield* remote.pendingRequest(tasks, scope, input);
          return yield* tasks.pendingRequest(scope, input);
        }),
      ).pipe(Effect.mapError(failure)),
    task_status: ({ taskId }) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (taskId.startsWith("remote-")) return yield* remote.control(tasks, scope, taskId);
          return yield* tasks.status(scope, taskId);
        }),
      ).pipe(Effect.mapError(failure)),
    task_cancel: ({ taskId }) =>
      McpInvocationContext.use((scope) =>
        Effect.gen(function* () {
          if (taskId.startsWith("remote-"))
            return yield* remote.control(tasks, scope, taskId, true);
          return yield* tasks.cancel(scope, taskId);
        }),
      ).pipe(Effect.mapError(failure)),
  });
});
export const DelegatedTaskRegistrationLive = McpServer.toolkit(DelegatedTaskToolkit).pipe(
  Layer.provide(DelegatedTaskToolkit.toLayer(handlers)),
);
