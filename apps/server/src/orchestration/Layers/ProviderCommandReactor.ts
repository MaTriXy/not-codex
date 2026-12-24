import { missingWorkspaceMessage } from "@notcodex/shared/path";
import { workspaceDirectoryStatus } from "../../orchestration-v2/WorkspaceActivity.ts";
import { isNativeResumeProvider, isSteeringProvider } from "@notcodex/shared/waitingRuns";
import { restartFailureActivity } from "../../orchestration-v2/ActiveRestart.ts";
import { restoreWorktree } from "../../orchestration-v2/LaunchWorkspace.ts";
import type { NativeForkSource, ProviderReturn } from "../../orchestration-v2/ContextHandoff.ts";
import { renderInlineHistory } from "../../provider/HandoffHistory.ts";
import { CheckpointReactor } from "../Services/CheckpointReactor.ts";
import {
  type ChatAttachment,
  CommandId,
  EventId,
  GitCommandError,
  type ModelSelection,
  type OrchestrationEvent,
  ProviderDriverKind,
  type ProjectId,
  type OrchestrationSession,
  ThreadId,
  type ProviderSession,
  type ProviderHistoryExchange,
  type RunId,
  type RuntimeMode,
  type TurnId,
} from "@notcodex/contracts";
import { isTemporaryWorktreeBranch, WORKTREE_BRANCH_PREFIX } from "@notcodex/shared/git";
import {
  canUpdateLiveClaudeModel,
  isRestartProviderAvailable,
  modelSelectionsEqual,
} from "@notcodex/shared/model";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import {
  makeEffectOutbox,
  TurnWorkspaceChanged,
  ContextHandoffChanged,
  type TurnStart,
} from "../../orchestration-v2/EffectOutbox.ts";
import {
  nativeThreadIdForSession,
  providerReturnIdentity,
  resumeCursorForReturn,
} from "../../orchestration-v2/ProviderAttemptIdentity.ts";
import { makeDeferredLaunch } from "../../orchestration-v2/DeferredLaunch.ts";
import { runIdForTurn } from "../../orchestration-v2/QueuedRunOrder.ts";
import { makeDelegatedTaskNotifications } from "../../orchestration-v2/DelegatedTaskNotifications.ts";
import { makeDelegatedQuestions } from "../../orchestration-v2/DelegatedQuestions.ts";
import { makeDelegatedTaskStops } from "../../orchestration-v2/DelegatedTaskStops.ts";
import { makeProviderRuntimeRecovery } from "../../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import { makeThreadCommandExecutor } from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import { decideProviderSessionTransition } from "../../orchestration-v2/ProviderSessionTransitionPolicy.ts";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { makeDrainableWorker } from "@notcodex/shared/DrainableWorker";

import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { increment, orchestrationEventsProcessedTotal } from "../../observability/Metrics.ts";
import { ProviderAdapterRequestError, ProviderValidationError } from "../../provider/Errors.ts";
import type { ProviderServiceError } from "../../provider/Errors.ts";
import { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import {
  ProviderCommandReactor,
  type ProviderCommandReactorShape,
} from "../Services/ProviderCommandReactor.ts";
import { canReplaceThreadTitle, DEFAULT_THREAD_TITLE } from "../threadTitles.ts";
import { worktreeResumeInstruction } from "../../orchestration-v2/WorktreeHandoff.ts";
import { readMcpProviderSession } from "../../mcp/McpProviderSession.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { VcsStatusBroadcaster } from "../../vcs/VcsStatusBroadcaster.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { forkParked, ServerActivation } from "../../serverActivation.ts";
const isGitCommandError = Schema.is(GitCommandError);
const isTurnWorkspaceChanged = Schema.is(TurnWorkspaceChanged);
const isProviderAdapterRequestError = Schema.is(ProviderAdapterRequestError);
const isProviderValidationError = Schema.is(ProviderValidationError);
const isProviderDriverKind = Schema.is(ProviderDriverKind);

type ProviderIntentEvent = Extract<
  OrchestrationEvent,
  {
    type:
      | "thread.meta-updated"
      | "thread.runtime-mode-set"
      | "thread.session-set"
      | "thread.message-sent"
      | "thread.turn-start-requested"
      | "thread.turn-interrupt-requested"
      | "thread.approval-response-requested"
      | "thread.user-input-response-requested"
      | "thread.session-stop-requested";
  }
>;

function toNonEmptyProviderInput(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : undefined;
}

function mapProviderSessionStatusToOrchestrationStatus(
  status: "connecting" | "ready" | "running" | "error" | "closed",
): OrchestrationSession["status"] {
  switch (status) {
    case "connecting":
      return "starting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    default:
      return "ready";
  }
}

const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";
const MAX_REGENERATION_ATTACHMENTS = 4;
const MAX_THREAD_TITLE_CONTEXT_CHARS = 8_000;
const MAX_FIRST_USER_TITLE_CONTEXT_CHARS = 2_000;
const THREAD_TITLE_CONTEXT_TRUNCATION_MARKER = "[Earlier content truncated]\n\n";
const FIRST_USER_CONTEXT_TRUNCATION_MARKER = "\n[First user message truncated]";

type ThreadTitleMessage = {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
};

function formatThreadTitleSection(message: ThreadTitleMessage): string | undefined {
  if (message.role === "system") {
    return undefined;
  }
  const text = message.text.trim();
  const attachmentSummary = (message.attachments ?? [])
    .map((attachment) => attachment.name)
    .join(", ");
  const contents = [
    ...(text.length > 0 ? [text] : []),
    ...(attachmentSummary.length > 0 ? [`[Attachments: ${attachmentSummary}]`] : []),
  ].join("\n");
  return contents.length > 0 ? `${message.role.toUpperCase()}:\n${contents}` : undefined;
}

function limitFirstUserSection(section: string): string {
  if (section.length <= MAX_FIRST_USER_TITLE_CONTEXT_CHARS) {
    return section;
  }
  return `${section.slice(
    0,
    MAX_FIRST_USER_TITLE_CONTEXT_CHARS - FIRST_USER_CONTEXT_TRUNCATION_MARKER.length,
  )}${FIRST_USER_CONTEXT_TRUNCATION_MARKER}`;
}

function collectRecentThreadTitleContext(
  messages: ReadonlyArray<ThreadTitleMessage>,
  maxChars: number,
): {
  readonly context: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly truncated: boolean;
} {
  let context = "";
  let truncated = false;
  const retainedAttachments: Array<ChatAttachment> = [];

  for (const message of messages.toReversed()) {
    const section = formatThreadTitleSection(message);
    if (section === undefined) {
      continue;
    }

    const separator = context.length > 0 ? "\n\n" : "";
    const available = maxChars - context.length - separator.length;
    if (section.length > available) {
      if (available > 0) {
        context = `${section.slice(-available)}${separator}${context}`;
        retainedAttachments.unshift(...(message.attachments ?? []));
      }
      truncated = true;
      break;
    }
    context = `${section}${separator}${context}`;
    retainedAttachments.unshift(...(message.attachments ?? []));
  }

  return { context, attachments: retainedAttachments, truncated };
}

function formatThreadTitleContext(messages: ReadonlyArray<ThreadTitleMessage>): {
  readonly message: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
} {
  const recent = collectRecentThreadTitleContext(messages, MAX_THREAD_TITLE_CONTEXT_CHARS);
  if (!recent.truncated) {
    return {
      message: recent.context,
      attachments: recent.attachments.slice(-MAX_REGENERATION_ATTACHMENTS),
    };
  }

  const firstUserMessage = messages.find(
    (message) => message.role === "user" && formatThreadTitleSection(message),
  );
  const firstUserSection = firstUserMessage
    ? formatThreadTitleSection(firstUserMessage)
    : undefined;
  if (!firstUserMessage || !firstUserSection) {
    return {
      message: `${THREAD_TITLE_CONTEXT_TRUNCATION_MARKER}${recent.context}`,
      attachments: recent.attachments.slice(-MAX_REGENERATION_ATTACHMENTS),
    };
  }

  const pinnedSection = limitFirstUserSection(firstUserSection);
  const recentContextBudget =
    MAX_THREAD_TITLE_CONTEXT_CHARS -
    pinnedSection.length -
    "\n\n".length -
    THREAD_TITLE_CONTEXT_TRUNCATION_MARKER.length;
  const retainedRecent = collectRecentThreadTitleContext(messages, recentContextBudget);
  const pinnedAttachment = firstUserMessage.attachments?.[0];
  const recentAttachments = retainedRecent.attachments.filter(
    (attachment) => attachment.id !== pinnedAttachment?.id,
  );

  return {
    message: `${pinnedSection}\n\n${THREAD_TITLE_CONTEXT_TRUNCATION_MARKER}${retainedRecent.context}`,
    attachments: [
      ...(pinnedAttachment ? [pinnedAttachment] : []),
      ...recentAttachments.slice(
        -(MAX_REGENERATION_ATTACHMENTS - (pinnedAttachment === undefined ? 0 : 1)),
      ),
    ],
  };
}

export function providerErrorLabel(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized && normalized.length > 0 ? normalized : "unknown";
}

export function providerErrorLabelFromInstanceHint(input: {
  readonly instanceId?: string | undefined;
  readonly modelSelectionInstanceId?: string | undefined;
  readonly sessionProvider?: string | undefined;
}): string {
  return providerErrorLabel(
    input.instanceId ?? input.modelSelectionInstanceId ?? input.sessionProvider,
  );
}

function findProviderAdapterRequestError(
  cause: Cause.Cause<unknown>,
): ProviderAdapterRequestError | undefined {
  const failReason = cause.reasons.find(Cause.isFailReason);
  return isProviderAdapterRequestError(failReason?.error) ? failReason.error : undefined;
}

function isUnknownPendingApprovalRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  const message = (error?.detail ?? Cause.pretty(cause)).toLowerCase();
  return (
    message.includes("unknown pending approval request") ||
    message.includes("unknown pending permission request") ||
    message.includes("unknown pending codex approval request")
  );
}

function isUnknownPendingUserInputRequestError(cause: Cause.Cause<ProviderServiceError>): boolean {
  const error = findProviderAdapterRequestError(cause);
  const message = (error?.detail ?? Cause.pretty(cause)).toLowerCase();
  return (
    message.includes("unknown pending user-input request") ||
    message.includes("unknown pending user input request") ||
    message.includes("unknown pending codex user input request")
  );
}

function stalePendingRequestDetail(
  requestKind: "approval" | "user-input",
  requestId: string,
): string {
  return `Stale pending ${requestKind} request: ${requestId}. Provider callback state does not survive app restarts or recovered sessions. Restart the turn to continue.`;
}

function buildGeneratedWorktreeBranchName(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^refs\/heads\//, "")
    .replace(/['"`]/g, "");

  const withoutPrefix = normalized.startsWith(`${WORKTREE_BRANCH_PREFIX}/`)
    ? normalized.slice(`${WORKTREE_BRANCH_PREFIX}/`.length)
    : normalized;

  const branchFragment = withoutPrefix
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/-+/g, "-")
    .replace(/^[./_-]+|[./_-]+$/g, "")
    .slice(0, 64)
    .replace(/[./_-]+$/g, "");

  const safeFragment = branchFragment.length > 0 ? branchFragment : "update";
  return `${WORKTREE_BRANCH_PREFIX}/${safeFragment}`;
}

const make = Effect.gen(function* () {
  const crypto = yield* Crypto.Crypto;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const checkpoints = yield* CheckpointReactor;
  const providerService = yield* ProviderService;
  const providerRegistry = yield* ProviderRegistry;
  const gitWorkflow = yield* GitWorkflowService;
  const fileSystem = yield* FileSystem.FileSystem;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster;
  const textGeneration = yield* TextGeneration;
  const serverSettingsService = yield* ServerSettingsService;
  const serverCommandId = (tag: string) =>
    crypto.randomUUIDv4.pipe(Effect.map((uuid) => CommandId.make(`server:${tag}:${uuid}`)));
  const serverEventId = () => crypto.randomUUIDv4.pipe(Effect.map(EventId.make));
  const outbox = yield* makeEffectOutbox;
  const prepareLaunch = yield* makeDeferredLaunch(outbox);
  const recovery = yield* makeProviderRuntimeRecovery;
  const taskStops = yield* makeDelegatedTaskStops;
  const taskQuestions = yield* makeDelegatedQuestions;
  const taskNotifications = yield* makeDelegatedTaskNotifications;
  const advanceQueue = Effect.fn("ProviderCommandReactor.advanceQueue")(function* (
    threadId: ThreadId,
  ) {
    for (const queued of yield* outbox.steering.ready(threadId)) {
      // Skip commands, changed models and blocked turns without recording
      // a rejected receipt on every session update.
      const command = {
        type: "queued-message.promote-to-steer",
        commandId: yield* serverCommandId("promote-steer"),
        threadId,
        unattended: true,
        ...queued,
      } as const;
      if (!(yield* outbox.steering.promotion(command))) continue;
      yield* orchestrationEngine
        .dispatch(command)
        .pipe(Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void));
    }
    const next = yield* outbox.nextWaiting(threadId);
    if (!next) return;
    const original = yield* Stream.runHead(orchestrationEngine.readEvents(next.sequence - 1, 1));
    if (
      Option.isNone(original) ||
      original.value.type !== "thread.turn-start-requested" ||
      String(original.value.eventId) !== next.runId ||
      original.value.payload.threadId !== threadId ||
      !original.value.payload.queueAfterActive
    ) {
      return yield* Effect.logError("Waiting turn has no matching committed request", {
        threadId,
        runId: next.runId,
      });
    }
    yield* orchestrationEngine
      .dispatch({
        type: "thread.queued-turn.release",
        commandId: yield* serverCommandId("queued-turn-release"),
        threadId,
        runId: next.runId,
        request: original.value.payload,
      })
      .pipe(Effect.catchTag("OrchestrationCommandInvariantError", () => Effect.void));
  });
  const finishStart = (
    event: TurnStart,
    status: { turnId: TurnId } | "failed" | "cancelled" | "interrupted",
    expected: "running" | "pending" = "pending",
  ) =>
    outbox.finish(event, status, expected).pipe(
      Effect.tap(() =>
        typeof status === "object" ? taskStops.onTurn(event.payload.threadId) : Effect.void,
      ),
      Effect.tap(() => Effect.interruptible(advanceQueue(event.payload.threadId))),
      Effect.catchCause((cause) =>
        Effect.logError("Could not finish provider effect", {
          eventId: event.eventId,
          cause: Cause.pretty(cause),
        }),
      ),
    );

  const threadModelSelections = new Map<string, ModelSelection>();

  const appendProviderFailureActivity = (input: {
    readonly threadId: ThreadId;
    readonly kind:
      | "provider.turn.steer.failed"
      | "provider.turn.start.failed"
      | "provider.turn.interrupt.failed"
      | "provider.approval.respond.failed"
      | "provider.user-input.respond.failed"
      | "provider.session.stop.failed";
    readonly summary: string;
    readonly detail: string;
    readonly turnId: TurnId | null;
    readonly createdAt: string;
    readonly requestId?: string;
  }) =>
    Effect.all({
      commandId: serverCommandId("provider-failure-activity"),
      eventId: serverEventId(),
    }).pipe(
      Effect.flatMap(({ commandId, eventId }) =>
        orchestrationEngine.dispatch({
          type: "thread.activity.append",
          commandId,
          threadId: input.threadId,
          activity: {
            id: eventId,
            tone: "error",
            kind: input.kind,
            summary: input.summary,
            payload: {
              detail: input.detail,
              ...(input.requestId ? { requestId: input.requestId } : {}),
            },
            turnId: input.turnId,
            createdAt: input.createdAt,
          },
          createdAt: input.createdAt,
        }),
      ),
    );

  const formatFailureDetail = (cause: Cause.Cause<unknown>): string => {
    return findProviderAdapterRequestError(cause)?.detail ?? Cause.pretty(cause);
  };

  const setThreadSession = (input: {
    readonly threadId: ThreadId;
    readonly unsentWorkspaceRun?: {
      runId: RunId;
      requestSequence: number;
    };
    readonly session: OrchestrationSession;
    readonly createdAt: string;
  }) =>
    serverCommandId("provider-session-set").pipe(
      Effect.flatMap((commandId) =>
        orchestrationEngine.dispatch({
          type: "thread.session.set",
          commandId,
          threadId: input.threadId,
          ...(input.unsentWorkspaceRun ? { unsentWorkspaceRun: input.unsentWorkspaceRun } : {}),
          session: input.session,
          createdAt: input.createdAt,
        }),
      ),
    );

  const setThreadSessionErrorOnTurnStartFailure = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly detail: string;
    readonly unsentWorkspace?: TurnStart;
    readonly preparation?: {
      readonly event: TurnStart;
      readonly branch: string;
      readonly worktreePath: string;
    };
    readonly createdAt: string;
  }) {
    const thread = yield* resolveThreadShell(input.threadId);
    if (!thread) {
      return;
    }
    const session = thread.session;
    let lastError = input.detail;
    // A failed checkout of an existing branch can leave its original
    // directory absent. Preserve Git's reason and the explicit setup retry.
    if (
      input.preparation &&
      !input.preparation.event.payload.deferredLaunch &&
      (yield* workspaceDirectoryStatus(fileSystem, input.preparation.worktreePath)) === "missing"
    ) {
      lastError = missingWorkspaceMessage(input.preparation.worktreePath) + "\n" + input.detail;
    }
    const failure = {
      ...(input.unsentWorkspace
        ? {
            unsentWorkspaceRun: {
              runId: runIdForTurn(input.unsentWorkspace),
              requestSequence: input.unsentWorkspace.sequence,
            },
          }
        : {}),
      threadId: input.threadId,
      session: {
        ...(session ?? {
          threadId: input.threadId,
          providerName: null,
          providerInstanceId: thread.modelSelection.instanceId,
          runtimeMode: thread.runtimeMode,
        }),
        status: !input.preparation && session?.status === "stopped" ? "stopped" : "error",
        activeTurnId: null,
        lastError,
        updatedAt: input.createdAt,
      },
      createdAt: input.createdAt,
    } as const;
    if (input.preparation) {
      const { event, branch, worktreePath } = input.preparation;
      yield* orchestrationEngine.dispatch({
        ...failure,
        type: "prepared-run.fail",
        commandId: yield* serverCommandId("prepare-failed"),
        runId: runIdForTurn(event),
        requestSequence: event.sequence,
        branch,
        worktreePath,
      });
    } else yield* setThreadSession(failure);
  });

  const resolveProject = Effect.fnUntraced(function* (projectId: ProjectId) {
    return yield* projectionSnapshotQuery
      .getProjectShellById(projectId)
      .pipe(Effect.map(Option.getOrUndefined));
  });

  /**
   * Recreates a thread's worktree from its branch when the directory has
   * disappeared. Provider sessions resume into the persisted cwd, so a missing
   * worktree makes every later turn fail as a bogus "session not found".
   * Failure stops this turn and holds waiting messages before provider setup.
   */
  const ensureThreadWorktree = Effect.fnUntraced(function* (
    event: TurnStart,
    thread: {
      readonly id: ThreadId;
      readonly projectId: ProjectId;
      readonly branch: string | null;
      readonly worktreePath: string | null;
    },
  ) {
    const { worktreePath, branch } = thread;
    if (!worktreePath || !branch) {
      return true;
    }
    const exists = yield* fileSystem.exists(worktreePath);
    if (exists) {
      return true;
    }
    const project = yield* resolveProject(thread.projectId);
    if (!project) {
      return yield* new TurnWorkspaceChanged({});
    }
    const cwd = project.workspaceRoot;
    if (!(yield* outbox.prepareWorktree(event, branch, worktreePath, cwd))) return false;
    yield* Effect.logWarning("provider command reactor recreating missing worktree", {
      threadId: thread.id,
      worktreePath,
      branch,
    });
    yield* restoreWorktree(gitWorkflow, cwd, branch, worktreePath);
    // Git may finish after a cancel, a workspace edit or a server takeover.
    // Recheck before creating a provider session, as well as at send time.
    return yield* outbox.validateWorkspace(event, worktreePath);
  });

  // Provider controls only need the current binding and workspace. Older
  // messages, checkpoints and activities must not block Stop or a reply.
  const resolveThreadShell = (threadId: ThreadId) =>
    projectionSnapshotQuery.getThreadShellById(threadId).pipe(Effect.map(Option.getOrUndefined));

  const resolveThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    return yield* projectionSnapshotQuery
      .getThreadDetailById(threadId, { activityKinds: [] })
      .pipe(Effect.map(Option.getOrUndefined));
  });

  const rejectStartedThreadModelChangeIfRequired = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly currentModelSelection: ModelSelection;
    readonly requestedModelSelection: ModelSelection | undefined;
  }) {
    const requestedModelSelection = input.requestedModelSelection;
    if (
      requestedModelSelection === undefined ||
      (input.currentModelSelection.instanceId === requestedModelSelection.instanceId &&
        input.currentModelSelection.model === requestedModelSelection.model)
    ) {
      return;
    }
    const providers = yield* providerRegistry.getProviders;
    const requiresNewThread =
      providers.find((snapshot) => snapshot.instanceId === input.currentModelSelection.instanceId)
        ?.requiresNewThreadForModelChange === true ||
      providers.find((snapshot) => snapshot.instanceId === requestedModelSelection.instanceId)
        ?.requiresNewThreadForModelChange === true;
    if (!requiresNewThread) {
      return;
    }
    return yield* new ProviderAdapterRequestError({
      provider: providerErrorLabelFromInstanceHint({
        instanceId: String(requestedModelSelection.instanceId),
        modelSelectionInstanceId: String(input.currentModelSelection.instanceId),
      }),
      method: "thread.turn.start",
      detail: `Thread '${input.threadId}' cannot switch models after the conversation has started. Start a new thread to use '${requestedModelSelection.model}'.`,
    });
  });

  const ensureSessionForThread = Effect.fn("ensureSessionForThread")(function* (
    threadId: ThreadId,
    createdAt: string,
    options?: {
      readonly modelSelection?: ModelSelection;
      readonly pendingTurnStart?: boolean;
      readonly contextHandoff?: boolean;
      readonly freshWorkspace?: boolean | undefined;
      readonly restartSource?: { instanceId: string; nativeThreadId: string | null } | undefined;
      readonly nativeContinuation?: boolean;
      readonly returnTo?: ProviderReturn | undefined;
      readonly nativeFork?: NativeForkSource | undefined;
    },
  ) {
    const thread = yield* resolveThreadShell(threadId);
    if (!thread) {
      return yield* Effect.die(new Error(`Thread '${threadId}' was not found in read model.`));
    }

    const desiredRuntimeMode = thread.runtimeMode;
    const requestedModelSelection = options?.modelSelection;
    const resolveActiveSession = (threadId: ThreadId) =>
      providerService
        .listSessions()
        .pipe(Effect.map((sessions) => sessions.find((session) => session.threadId === threadId)));

    const activeSession = yield* resolveActiveSession(threadId);
    const activeThreadSession =
      thread.session !== null && thread.session.status !== "stopped" && activeSession
        ? thread.session
        : null;
    if (
      activeThreadSession !== null &&
      activeSession !== undefined &&
      (activeThreadSession.providerInstanceId === undefined ||
        activeSession.providerInstanceId === undefined)
    ) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(activeThreadSession.providerName ?? undefined),
        method: "thread.turn.start",
        detail: `Thread '${threadId}' has an active provider session without a provider instance id.`,
      });
    }
    const currentInstanceId =
      activeThreadSession !== null &&
      activeSession !== undefined &&
      activeSession.providerInstanceId !== undefined
        ? activeSession.providerInstanceId
        : (thread.session?.providerInstanceId ?? thread.modelSelection.instanceId);
    const desiredModelSelection = requestedModelSelection ?? thread.modelSelection;
    const desiredInstanceId = desiredModelSelection.instanceId;
    const replacing =
      options?.freshWorkspace === true ||
      (options?.contextHandoff === true && currentInstanceId !== desiredInstanceId);
    const desiredInfo = yield* providerService.getInstanceInfo(desiredInstanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderAdapterRequestError({
            provider: providerErrorLabelFromInstanceHint({
              instanceId: String(desiredModelSelection.instanceId),
            }),
            method: "thread.turn.start",
            detail: `Requested provider instance '${desiredInstanceId}' is not configured in this build.`,
          }),
      ),
    );
    const currentInfo =
      replacing || currentInstanceId === desiredInstanceId
        ? desiredInfo
        : yield* providerService.getInstanceInfo(currentInstanceId).pipe(
            Effect.mapError(
              () =>
                new ProviderAdapterRequestError({
                  provider: providerErrorLabelFromInstanceHint({
                    instanceId: String(currentInstanceId),
                    modelSelectionInstanceId: String(thread.modelSelection.instanceId),
                    sessionProvider: thread.session?.providerName ?? undefined,
                  }),
                  method: "thread.turn.start",
                  detail: `Thread '${threadId}' references unknown provider instance '${currentInstanceId}'. The instance is not configured in this build.`,
                }),
            ),
          );
    const desiredDriverKind = desiredInfo.driverKind;
    if (!isProviderDriverKind(desiredDriverKind)) {
      return yield* new ProviderAdapterRequestError({
        provider: providerErrorLabel(String(desiredDriverKind)),
        method: "thread.turn.start",
        detail: `Requested provider instance '${desiredInstanceId}' uses unknown provider driver '${desiredDriverKind}'. The driver is not installed in this build.`,
      });
    }
    const preferredProvider: ProviderDriverKind = desiredDriverKind;
    if (!desiredInfo.enabled) {
      return yield* new ProviderAdapterRequestError({
        provider: preferredProvider,
        method: "thread.turn.start",
        detail: `Requested provider instance '${desiredInstanceId}' is disabled.`,
      });
    }
    if (!replacing && thread.session !== null) {
      yield* rejectStartedThreadModelChangeIfRequired({
        threadId,
        currentModelSelection:
          activeSession?.model !== undefined
            ? {
                ...thread.modelSelection,
                instanceId: currentInstanceId,
                model: activeSession.model,
              }
            : thread.modelSelection,
        requestedModelSelection,
      });
    }
    if (!replacing && thread.session !== null && desiredInstanceId !== currentInstanceId) {
      if (currentInfo.driverKind !== desiredInfo.driverKind) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail: `Thread '${threadId}' is bound to driver '${currentInfo.driverKind}' and cannot switch to '${desiredInfo.driverKind}'.`,
        });
      }
      if (
        currentInfo.continuationIdentity.continuationKey !==
        desiredInfo.continuationIdentity.continuationKey
      ) {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail: `Thread '${threadId}' cannot switch from instance '${currentInstanceId}' to '${desiredInstanceId}' because their provider resume state is incompatible.`,
        });
      }
    }
    if (options?.pendingTurnStart === true && thread.session?.status !== "running") {
      yield* setThreadSession({
        threadId,
        session: {
          threadId,
          status: "starting",
          providerName: replacing
            ? preferredProvider
            : (activeSession?.provider ?? preferredProvider),
          providerInstanceId: replacing
            ? desiredInstanceId
            : (activeSession?.providerInstanceId ?? desiredInstanceId),
          runtimeMode: desiredRuntimeMode,
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      });
    }
    const project = yield* resolveProject(thread.projectId);
    const effectiveCwd = resolveThreadWorkspaceCwd({
      thread,
      projects: project ? [project] : [],
    });

    // Check even a live provider before reusing it. A renamed directory can
    // still be open in the process while its original path no longer exists.
    const folder = effectiveCwd
      ? yield* workspaceDirectoryStatus(fileSystem, effectiveCwd)
      : "unknown";
    if (effectiveCwd && (folder === "missing" || folder === "not-directory")) {
      return yield* new ProviderAdapterRequestError({
        provider: preferredProvider,
        method: "thread.turn.start",
        workspaceMissing: true,
        detail: missingWorkspaceMessage(effectiveCwd),
      });
    }
    if (options?.freshWorkspace && folder !== "directory") {
      return yield* new ProviderAdapterRequestError({
        provider: preferredProvider,
        method: "thread.turn.start",
        detail:
          "The destination folder is unavailable. Move this thread to an existing folder and try again.",
      });
    }
    const identity = yield* providerReturnIdentity(
      crypto,
      desiredInfo,
      effectiveCwd,
      desiredRuntimeMode,
      desiredModelSelection,
    );
    // Native continuation cannot fall back to a fresh conversation.
    if (
      options?.nativeContinuation &&
      (!isNativeResumeProvider(preferredProvider) ||
        currentInstanceId !== desiredInstanceId ||
        !identity ||
        identity !== options.returnTo?.identity ||
        (activeSession &&
          (activeSession.provider !== preferredProvider ||
            nativeThreadIdForSession(activeSession) !== options.returnTo.nativeThreadId)))
    )
      return yield* new ProviderAdapterRequestError({
        provider: preferredProvider,
        method: "thread.turn.start",
        detail: "The original provider session is no longer available to resume.",
      });
    const targetSession = {
      workspace: effectiveCwd,
      runtimeMode: desiredRuntimeMode,
      identity,
      resumedRestart: false,
      nativeForkId: undefined as string | undefined,
    };
    const fork = options?.nativeFork;
    const startProviderSession = (input?: {
      readonly refreshIdleProgramAt?: string;
      readonly resumeCursor?: unknown;
      readonly provider?: ProviderDriverKind;
    }) =>
      providerService.startSession(
        threadId,
        {
          threadId,
          ...(preferredProvider ? { provider: preferredProvider } : {}),
          providerInstanceId: desiredInstanceId,
          ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
          ...(thread.title ? { title: thread.title } : {}),
          modelSelection: desiredModelSelection,
          ...(input?.resumeCursor !== undefined ? { resumeCursor: input.resumeCursor } : {}),
          ...(input?.refreshIdleProgramAt
            ? { refreshIdleProgramAt: input.refreshIdleProgramAt }
            : {}),
          ...(options?.nativeContinuation &&
          options.returnTo &&
          (preferredProvider === "claudeAgent" || preferredProvider === "opencode")
            ? { nativeResume: { nativeThreadId: options.returnTo.nativeThreadId } }
            : {}),
          ...(options?.freshWorkspace ? { freshWorkspace: true } : {}),
          runtimeMode: desiredRuntimeMode,
        },
        fork && fork.identity === identity && options?.freshWorkspace
          ? {
              sessionId: fork.sessionId,
              messageId: fork.messageId,
              ...(fork.sessionFile ? { sessionFile: fork.sessionFile } : {}),
              continuationKey: desiredInfo.continuationIdentity.continuationKey,
            }
          : undefined,
      );

    const bindSessionToThread = (session: ProviderSession) =>
      Effect.gen(function* () {
        if (session.providerInstanceId === undefined) {
          return yield* new ProviderAdapterRequestError({
            provider: providerErrorLabel(session.provider),
            method: "thread.turn.start",
            detail: `Provider session '${session.threadId}' started without a provider instance id.`,
          });
        }
        yield* setThreadSession({
          threadId,
          session: {
            threadId,
            status:
              options?.pendingTurnStart === true && session.status === "ready"
                ? "starting"
                : mapProviderSessionStatusToOrchestrationStatus(session.status),
            providerName: session.provider,
            providerInstanceId: session.providerInstanceId,
            runtimeMode: desiredRuntimeMode,
            // Provider turn ids are not orchestration turn ids.
            activeTurnId: null,
            lastError: session.lastError ?? null,
            updatedAt: session.updatedAt,
          },
          createdAt,
        });
      });

    // Claude reads its interrupted transcript and resume options at process startup.
    const reopenClaude = options?.nativeContinuation && preferredProvider === "claudeAgent";
    if (!replacing && !reopenClaude && activeThreadSession && activeSession) {
      const existingSessionThreadId = thread.id;
      const previousSelection = threadModelSelections.get(threadId);
      const selection = {
        ...(previousSelection ?? thread.modelSelection),
        instanceId: currentInstanceId,
        model: activeSession.model ?? previousSelection?.model ?? thread.modelSelection.model,
      };
      const modelChanged =
        requestedModelSelection !== undefined &&
        requestedModelSelection.model !== activeSession.model;
      const shouldRestartForModelChange =
        modelChanged &&
        (yield* providerService.getCapabilities(desiredInstanceId)).sessionModelSwitch ===
          "unsupported";
      const transition = decideProviderSessionTransition({
        current: {
          driver: activeSession.provider,
          continuationIdentity: currentInfo.continuationIdentity,
          modelSelection: selection,
          workspace: activeSession.cwd,
          runtimeMode: activeThreadSession.runtimeMode,
          interactionMode: thread.interactionMode,
        },
        target: {
          driver: preferredProvider,
          continuationIdentity: desiredInfo.continuationIdentity,
          modelSelection:
            requestedModelSelection ??
            (currentInstanceId === desiredInstanceId ? selection : desiredModelSelection),
          workspace: effectiveCwd,
          runtimeMode: desiredRuntimeMode,
          interactionMode: thread.interactionMode,
          available: desiredInfo.enabled,
        },
        selectionTransition: {
          type:
            shouldRestartForModelChange || preferredProvider === "claudeAgent"
              ? "restart_session"
              : "apply_on_next_turn",
        },
      });
      if (transition.type === "reject" || transition.type === "create_with_handoff") {
        return yield* new ProviderAdapterRequestError({
          provider: preferredProvider,
          method: "thread.turn.start",
          detail:
            transition.type === "reject"
              ? transition.reason
              : "The provider continuation identity changed. Start a new thread to keep this session intact.",
        });
      }
      const refreshIdleSession =
        transition.type !== "restart_and_resume" &&
        !shouldRestartForModelChange &&
        options?.pendingTurnStart === true &&
        !options.nativeContinuation &&
        (activeSession.provider === "codex" || activeSession.provider === "claudeAgent") &&
        !thread.backgroundLiveness &&
        currentInstanceId === desiredInstanceId &&
        activeSession.status === "ready" &&
        !activeSession.activeTurnId &&
        !thread.hasPendingApprovals &&
        !thread.hasPendingUserInput &&
        nativeThreadIdForSession(activeSession) !== undefined &&
        providerService.shouldRefreshSession !== undefined &&
        (yield* providerService.shouldRefreshSession(activeSession));
      if (
        transition.type !== "restart_and_resume" &&
        !shouldRestartForModelChange &&
        !refreshIdleSession
      ) {
        return targetSession;
      }

      const resumeCursor = shouldRestartForModelChange
        ? undefined
        : (activeSession?.resumeCursor ?? undefined);
      yield* Effect.logInfo("provider command reactor restarting provider session", {
        threadId,
        existingSessionThreadId,
        currentProvider: activeSession?.provider,
        currentInstanceId,
        desiredInstanceId,
        desiredProvider: desiredModelSelection.instanceId,
        currentRuntimeMode: thread.session?.runtimeMode,
        desiredRuntimeMode: thread.runtimeMode,
        transition: transition.type,
        previousCwd: activeSession?.cwd,
        desiredCwd: effectiveCwd,
        modelChanged,
        refreshIdleSession,
        shouldRestartForModelChange,
        hasResumeCursor: resumeCursor !== undefined,
      });
      const restartedSession = yield* startProviderSession({
        ...(resumeCursor !== undefined ? { resumeCursor } : {}),
        ...(refreshIdleSession ? { refreshIdleProgramAt: activeSession.updatedAt } : {}),
      });
      yield* Effect.logInfo("provider command reactor restarted provider session", {
        threadId,
        previousSessionId: existingSessionThreadId,
        restartedSessionThreadId: restartedSession.threadId,
        provider: restartedSession.provider,
        runtimeMode: restartedSession.runtimeMode,
        cwd: restartedSession.cwd,
      });
      yield* bindSessionToThread(restartedSession);
      return targetSession;
    }

    // A restart may keep the native conversation only when both the source
    // attempt and the live adapter agree on its ID and continuation group.
    const source = options?.restartSource;
    let restartId: string | undefined;
    if (
      replacing &&
      !options?.freshWorkspace &&
      source?.nativeThreadId &&
      activeSession &&
      source.instanceId === currentInstanceId &&
      activeSession.providerInstanceId === currentInstanceId &&
      activeSession.provider === preferredProvider &&
      activeSession.cwd === effectiveCwd &&
      activeSession.runtimeMode === desiredRuntimeMode &&
      nativeThreadIdForSession(activeSession) === source.nativeThreadId
    ) {
      const routing = yield* providerService.getInstanceInfo(currentInstanceId).pipe(Effect.option);
      if (
        Option.isSome(routing) &&
        routing.value.driverKind === preferredProvider &&
        routing.value.continuationIdentity.continuationKey ===
          desiredInfo.continuationIdentity.continuationKey
      )
        restartId = source.nativeThreadId;
    }
    const previous = options?.returnTo;
    const resumeId =
      restartId ??
      (previous && previous.identity === identity ? previous.nativeThreadId : undefined);
    const resumeCursor = resumeId ? resumeCursorForReturn(preferredProvider, resumeId) : undefined;
    const startedSession = yield* startProviderSession(resumeCursor ? { resumeCursor } : undefined);
    yield* bindSessionToThread(startedSession);
    return {
      ...targetSession,
      nativeForkId: startedSession.nativeForkId,
      resumedRestart:
        !!restartId &&
        startedSession.providerInstanceId === desiredInstanceId &&
        nativeThreadIdForSession(startedSession) === restartId,
    };
  });

  const buildSendTurnRequestForThread = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly messageText: string;
    readonly contextHandoff: boolean;
    readonly freshWorkspace: boolean | undefined;
    readonly restartSource: { instanceId: string; nativeThreadId: string | null } | undefined;
    readonly nativeContinuation: boolean;
    readonly returnTo: ProviderReturn | undefined;
    readonly nativeFork: NativeForkSource | undefined;
    readonly history: ReadonlyArray<ProviderHistoryExchange> | undefined;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly modelSelection?: ModelSelection;
    readonly interactionMode?: "default" | "plan";
    readonly createdAt: string;
  }) {
    const thread = yield* resolveThreadShell(input.threadId);
    if (!thread) {
      return yield* Effect.die(
        new Error(`Thread '${input.threadId}' was not found in read model.`),
      );
    }
    const session = yield* ensureSessionForThread(input.threadId, input.createdAt, {
      ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
      pendingTurnStart: true,
      contextHandoff: input.contextHandoff,
      freshWorkspace: input.freshWorkspace,
      restartSource: input.restartSource,
      nativeContinuation: input.nativeContinuation,
      returnTo: input.returnTo,
      nativeFork: input.nativeFork,
    });
    if (input.modelSelection !== undefined) {
      threadModelSelections.set(input.threadId, input.modelSelection);
    }
    const normalizedAttachments = input.attachments ?? [];
    const activeSession = yield* providerService
      .listSessions()
      .pipe(
        Effect.map((sessions) => sessions.find((session) => session.threadId === input.threadId)),
      );
    // Codex can recover a missing native thread by opening a new one. Only
    // omit earlier exchanges after the adapter confirms the expected id.
    const nativeThreadId = activeSession ? nativeThreadIdForSession(activeSession) : undefined;
    const resumed =
      input.returnTo &&
      input.returnTo.identity === session.identity &&
      input.returnTo.nativeThreadId === nativeThreadId &&
      activeSession?.providerInstanceId === input.modelSelection?.instanceId
        ? input.returnTo
        : undefined;
    if (input.nativeContinuation && (!resumed || !isNativeResumeProvider(activeSession?.provider)))
      return yield* new ProviderAdapterRequestError({
        provider:
          activeSession?.provider ?? providerErrorLabel(String(input.modelSelection?.instanceId)),
        method: "thread.turn.start",
        detail: "The provider reopened a different session. The interrupted request was not sent.",
      });
    const nativeFork =
      session.nativeForkId !== undefined &&
      session.nativeForkId === nativeThreadId &&
      activeSession !== undefined &&
      activeSession.providerInstanceId === input.modelSelection?.instanceId;
    const history =
      session.resumedRestart || nativeFork ? undefined : resumed ? resumed.history : input.history;
    const nativeHistory = activeSession?.provider === "codex" ? history : undefined;
    const normalizedInput = toNonEmptyProviderInput(
      history && !nativeHistory
        ? renderInlineHistory(input.messageText, history)
        : input.messageText,
    );
    const sessionModelSwitch =
      activeSession === undefined
        ? "in-session"
        : activeSession.providerInstanceId === undefined
          ? yield* new ProviderAdapterRequestError({
              provider: providerErrorLabel(activeSession.provider),
              method: "thread.turn.start",
              detail: `Active provider session '${activeSession.threadId}' is missing a provider instance id.`,
            })
          : (yield* providerService.getCapabilities(activeSession.providerInstanceId))
              .sessionModelSwitch;
    const requestedModelSelection =
      input.modelSelection ?? threadModelSelections.get(input.threadId) ?? thread.modelSelection;
    const modelForTurn =
      sessionModelSwitch === "unsupported" && input.modelSelection === undefined
        ? activeSession?.model !== undefined
          ? {
              ...requestedModelSelection,
              model: activeSession.model,
            }
          : requestedModelSelection
        : input.modelSelection;

    return {
      session,
      nativeThreadId,
      previousRunId: resumed?.runId,
      exchangeCount: history?.length ?? 0,
      request: {
        threadId: input.threadId,
        ...(input.nativeContinuation && resumed
          ? { nativeResume: { nativeThreadId: resumed.nativeThreadId } }
          : {}),
        ...(normalizedInput ? { input: normalizedInput } : {}),
        ...(nativeHistory ? { history: nativeHistory } : {}),
        ...(normalizedAttachments.length > 0 ? { attachments: normalizedAttachments } : {}),
        ...(modelForTurn !== undefined ? { modelSelection: modelForTurn } : {}),
        ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
      },
    };
  });

  const maybeGenerateAndRenameWorktreeBranchForFirstTurn = Effect.fn(
    "maybeGenerateAndRenameWorktreeBranchForFirstTurn",
  )(function* (input: {
    readonly threadId: ThreadId;
    readonly branch: string | null;
    readonly worktreePath: string | null;
    readonly messageText: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
  }) {
    if (!input.branch || !input.worktreePath) {
      return;
    }
    if (!isTemporaryWorktreeBranch(input.branch)) {
      return;
    }

    const oldBranch = input.branch;
    const cwd = input.worktreePath;
    const attachments = input.attachments ?? [];
    yield* Effect.gen(function* () {
      const { textGenerationModelSelection: modelSelection } =
        yield* serverSettingsService.getSettings;

      const generated = yield* textGeneration.generateBranchName({
        cwd,
        message: input.messageText,
        ...(attachments.length > 0 ? { attachments } : {}),
        modelSelection,
      });
      if (!generated) return;

      const targetBranch = buildGeneratedWorktreeBranchName(generated.branch);
      if (targetBranch === oldBranch) return;

      const renamed = yield* gitWorkflow.renameBranch({ cwd, oldBranch, newBranch: targetBranch });
      yield* orchestrationEngine.dispatch({
        type: "thread.meta.update",
        commandId: yield* serverCommandId("worktree-branch-rename"),
        threadId: input.threadId,
        branch: renamed.branch,
        worktreePath: cwd,
      });
      yield* vcsStatusBroadcaster.refreshStatus(cwd).pipe(Effect.ignoreCause({ log: true }));
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider command reactor failed to generate or rename worktree branch", {
          threadId: input.threadId,
          cwd,
          oldBranch,
          cause: Cause.pretty(cause),
        }),
      ),
    );
  });

  const maybeGenerateThreadTitleForFirstTurn = Effect.fn("maybeGenerateThreadTitleForFirstTurn")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly cwd: string;
      readonly messageText: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly titleSeed?: string;
    }) {
      const attachments = input.attachments ?? [];
      yield* Effect.gen(function* () {
        const { textGenerationModelSelection: modelSelection } =
          yield* serverSettingsService.getSettings;

        const generated = yield* textGeneration
          .generateThreadTitle({
            cwd: input.cwd,
            message: input.messageText,
            ...(attachments.length > 0 ? { attachments } : {}),
            modelSelection,
          })
          .pipe(Effect.retry({ times: 2, schedule: Schedule.exponential("2 seconds") }));
        if (!generated) return;

        const thread = yield* resolveThreadShell(input.threadId);
        if (!thread) return;
        if (!canReplaceThreadTitle(thread.title, input.titleSeed)) {
          return;
        }

        yield* orchestrationEngine.dispatch({
          type: "thread.meta.update",
          commandId: yield* serverCommandId("thread-title-rename"),
          threadId: input.threadId,
          title: generated.title,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("provider command reactor failed to generate or rename thread title", {
            threadId: input.threadId,
            cwd: input.cwd,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    },
  );

  const regenerateThreadTitle = Effect.fn("regenerateThreadTitle")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.meta-updated" }>,
    requestId: CommandId,
  ) {
    if (event.payload.regenerateTitle !== true) {
      return { _tag: "Superseded" } as const;
    }

    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread || thread.titleRegeneration?.requestId !== requestId) {
      return { _tag: "Superseded" } as const;
    }

    const { message, attachments } = formatThreadTitleContext(thread.messages);
    if (message.length === 0) {
      return { _tag: "Completed", title: undefined } as const;
    }

    const previousTitle = event.payload.previousTitle ?? thread.title;
    if (thread.title !== previousTitle) {
      return { _tag: "Superseded" } as const;
    }
    const project = yield* resolveProject(thread.projectId);
    const cwd =
      resolveThreadWorkspaceCwd({
        thread,
        projects: project ? [project] : [],
      }) ?? process.cwd();
    const { textGenerationModelSelection: modelSelection } =
      yield* serverSettingsService.getSettings;
    const generated = yield* textGeneration.generateThreadTitle({
      cwd,
      message,
      previousTitle,
      ...(attachments.length > 0 ? { attachments } : {}),
      modelSelection,
    });
    if (generated.title === DEFAULT_THREAD_TITLE || generated.title === previousTitle) {
      return { _tag: "Completed", title: undefined } as const;
    }

    const latestThread = yield* resolveThreadShell(event.payload.threadId);
    if (
      !latestThread ||
      latestThread.titleRegeneration?.requestId !== requestId ||
      latestThread.title !== previousTitle
    ) {
      return { _tag: "Superseded" } as const;
    }

    return { _tag: "Completed", title: generated.title } as const;
  });
  const dispatchThreadTitleRegenerationCompletion = Effect.fn(
    "dispatchThreadTitleRegenerationCompletion",
  )(function* (input: {
    readonly threadId: ThreadId;
    readonly requestId: CommandId;
    readonly title?: string;
  }) {
    yield* orchestrationEngine.dispatch({
      type: "thread.title.regeneration.complete",
      commandId: yield* serverCommandId("thread-title-regeneration-complete"),
      threadId: input.threadId,
      requestId: input.requestId,
      ...(input.title !== undefined ? { title: input.title } : {}),
    });
  });
  const findInterruptedThreadTitleRegenerations = Effect.fn(
    "findInterruptedThreadTitleRegenerations",
  )(function* () {
    const readModel = yield* projectionSnapshotQuery.getCommandReadModel();
    return readModel.threads.flatMap((thread) => {
      const requestId = thread.titleRegeneration?.requestId;
      return requestId === undefined ? [] : [{ threadId: thread.id, requestId }];
    });
  });
  const clearInterruptedThreadTitleRegenerations = Effect.fn(
    "clearInterruptedThreadTitleRegenerations",
  )(function* (
    interrupted: ReadonlyArray<{ readonly threadId: ThreadId; readonly requestId: CommandId }>,
  ) {
    yield* Effect.forEach(
      interrupted,
      ({ threadId, requestId }) => {
        return dispatchThreadTitleRegenerationCompletion({
          threadId,
          requestId,
        }).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.interrupt;
            }
            return Effect.logWarning(
              "provider command reactor failed to clear interrupted title regeneration",
              {
                threadId,
                cause: Cause.pretty(cause),
              },
            );
          }),
        );
      },
      { discard: true },
    );
  });
  const processThreadTitleRegenerationSafely = Effect.fn("processThreadTitleRegenerationSafely")(
    function* (event: Extract<ProviderIntentEvent, { type: "thread.meta-updated" }>) {
      if (event.payload.regenerateTitle !== true) {
        return;
      }

      const requestId = event.payload.titleRegeneration?.requestId ?? event.commandId;
      if (requestId === null) {
        return;
      }
      const result = yield* regenerateThreadTitle(event, requestId).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.failCause(cause);
          }
          return Effect.logWarning("provider command reactor failed to regenerate thread title", {
            threadId: event.payload.threadId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ _tag: "Completed", title: undefined } as const));
        }),
      );
      if (result._tag === "Superseded") {
        return;
      }

      const completion = {
        threadId: event.payload.threadId,
        requestId,
        ...(result.title !== undefined ? { title: result.title } : {}),
      };
      yield* dispatchThreadTitleRegenerationCompletion(completion).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.failCause(cause);
          }
          return Effect.logWarning(
            "provider command reactor retrying title regeneration completion",
            {
              threadId: event.payload.threadId,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.andThen(dispatchThreadTitleRegenerationCompletion(completion)));
        }),
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) {
            return Effect.failCause(cause);
          }
          return Effect.logWarning(
            "provider command reactor failed to complete title regeneration",
            {
              threadId: event.payload.threadId,
              cause: Cause.pretty(cause),
            },
          );
        }),
      ),
  );
  const threadTitleRegenerationWorker = yield* makeDrainableWorker(
    processThreadTitleRegenerationSafely,
  );

  // The event sink cancels the pending outbox row before publishing Stop.
  // Wake only the matching preparation, even when its provider RPC is stuck.
  const preparingPrompts = new Map<ThreadId, Effect.Effect<void>>();

  const processTurnStartRequested = Effect.fn("processTurnStartRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.turn-start-requested" }>,
  ) {
    const thread = yield* resolveThread(event.payload.threadId);
    if (!thread) {
      return yield* finishStart(event, "cancelled");
    }

    const message = thread.messages.find((entry) => entry.id === event.payload.messageId);
    const worktreeResume = event.payload.worktreeHandoffTurnId !== undefined;
    if (!message || (message.role !== "user" && !(worktreeResume && message.role === "system"))) {
      yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.start.failed",
        summary: "Provider turn start failed",
        detail: `User message '${event.payload.messageId}' was not found for turn start request.`,
        turnId: null,
        createdAt: event.payload.createdAt,
      });
      return yield* finishStart(event, "failed");
    }

    const handleTurnStartFailure = Effect.fnUntraced(function* (
      cause: Cause.Cause<unknown>,
      worktreeFailed = false,
    ) {
      if (Cause.hasInterruptsOnly(cause)) {
        return;
      }
      const failure = Cause.squash(cause);
      const missingConversation =
        isProviderValidationError(failure) &&
        failure.missingResumeState &&
        failure.operation === "ProviderService.sendTurn"
          ? yield* outbox.handoffs
              .missingClaudeFailure(thread.id, event.sequence)
              .pipe(Effect.catch(() => Effect.succeed(undefined)))
          : undefined;
      const detail =
        missingConversation ??
        (worktreeFailed && failure instanceof Error
          ? isGitCommandError(failure)
            ? failure.detail
            : failure.message
          : formatFailureDetail(cause));
      yield* setThreadSessionErrorOnTurnStartFailure({
        ...(!event.payload.nativeContinuation &&
        !worktreeFailed &&
        findProviderAdapterRequestError(cause)?.workspaceMissing
          ? { unsentWorkspace: event }
          : {}),
        ...(worktreeFailed && thread.branch && thread.worktreePath
          ? { preparation: { event, branch: thread.branch, worktreePath: thread.worktreePath } }
          : {}),
        threadId: event.payload.threadId,
        detail,
        createdAt: event.payload.createdAt,
      }).pipe(
        Effect.flatMap(() =>
          appendProviderFailureActivity({
            threadId: event.payload.threadId,
            kind: "provider.turn.start.failed",
            summary: "Provider turn start failed",
            detail,
            turnId: null,
            createdAt: event.payload.createdAt,
          }),
        ),
        Effect.asVoid,
      );
    });

    const recoverTurnStartFailure = (cause: Cause.Cause<unknown>, worktreeFailed = false) =>
      handleTurnStartFailure(cause, worktreeFailed).pipe(
        Effect.catchCause((recoveryCause) =>
          Effect.logWarning("provider command reactor failed to recover turn start failure", {
            eventType: event.type,
            threadId: event.payload.threadId,
            cause: Cause.pretty(recoveryCause),
            originalCause: Cause.pretty(cause),
          }),
        ),
      );

    const prepare = <A, E>(task: Effect.Effect<A, E>, worktreeFailed = false) =>
      task.pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
          const moved = cause.reasons.some(
            (reason) => Cause.isFailReason(reason) && isTurnWorkspaceChanged(reason.error),
          );
          return recoverTurnStartFailure(cause, worktreeFailed && !moved).pipe(
            Effect.andThen(finishStart(event, moved ? "interrupted" : "failed")),
            Effect.as(false as const),
          );
        }),
      );
    if (!(yield* prepare(outbox.validateWorkspace(event)))) return;
    if (event.payload.deferredLaunch) {
      if (!(yield* prepare(prepareLaunch(event, thread), true))) return;
    } else if (!(yield* prepare(ensureThreadWorktree(event, thread), true))) return;

    const run = yield* outbox.runs.get(event);
    let renameAfterClaim: Effect.Effect<void> | undefined;
    const isFirstUserMessageTurn =
      !worktreeResume &&
      !event.payload.nativeContinuation &&
      thread.messages.filter((entry) => entry.role === "user").length === 1;
    if (isFirstUserMessageTurn) {
      const project = yield* resolveProject(thread.projectId);
      const generationCwd =
        resolveThreadWorkspaceCwd({
          thread,
          projects: project ? [project] : [],
        }) ?? process.cwd();
      const generationInput = {
        messageText: message.text,
        ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
        ...(event.payload.titleSeed !== undefined ? { titleSeed: event.payload.titleSeed } : {}),
      };

      const rename = maybeGenerateAndRenameWorktreeBranchForFirstTurn({
        threadId: event.payload.threadId,
        branch: thread.branch,
        worktreePath: thread.worktreePath,
        ...generationInput,
      });
      // A prepared run must still match the original branch at claim time.
      if (run?.workspacePreparation) renameAfterClaim = rename;
      else yield* rename.pipe(Effect.forkScoped);

      if (canReplaceThreadTitle(thread.title, event.payload.titleSeed)) {
        yield* maybeGenerateThreadTitleForFirstTurn({
          threadId: event.payload.threadId,
          cwd: generationCwd,
          ...generationInput,
        }).pipe(Effect.forkScoped);
      }
    }

    // A queued request retains its provider selection across restarts and later edits.
    const selected =
      event.payload.modelSelection ??
      (run && !modelSelectionsEqual(run.modelSelection, thread.modelSelection)
        ? run.modelSelection
        : undefined);
    const input = worktreeResume ? worktreeResumeInstruction : message.text;
    const transfer = yield* prepare(outbox.mergeBacks.prepare(thread.id, input));
    if (transfer === false) return;
    if (transfer && !transfer.message) {
      yield* prepare(Effect.fail(new ContextHandoffChanged({})));
      return;
    }
    const source =
      event.payload.nativeContinuation && event.payload.manualContinuationOfRunId
        ? yield* prepare(
            outbox.handoffs.interrupted(thread.id, event.payload.manualContinuationOfRunId),
          )
        : undefined;
    if (source === false) return;
    if (
      event.payload.nativeContinuation &&
      (!source || transfer || source.instanceId !== (selected ?? thread.modelSelection).instanceId)
    ) {
      yield* prepare(Effect.fail(new ContextHandoffChanged({})));
      return;
    }
    const messageText = source ? "" : (transfer?.message ?? input);
    const handoff =
      event.payload.freshContext || source
        ? undefined
        : yield* prepare(
            outbox.handoffs.prepare(
              thread.id,
              messageText,
              event.payload.restartAttemptOrdinal && event.payload.releasedRunId
                ? {
                    runId: event.payload.releasedRunId,
                    ordinal: event.payload.restartAttemptOrdinal,
                  }
                : undefined,
              event.payload.worktreeHandoffTurnId,
            ),
          );
    if (handoff === false) return;
    const selection = selected ?? thread.modelSelection;
    if (handoff && handoff.target !== selection.instanceId) {
      yield* prepare(Effect.fail(new ContextHandoffChanged({})));
      return;
    }
    const sendTurnRequest = yield* prepare(
      buildSendTurnRequestForThread({
        threadId: event.payload.threadId,
        messageText,
        history: handoff?.history,
        restartSource: handoff?.source,
        nativeContinuation: !!source,
        returnTo: source ? { ...source, history: undefined } : handoff?.returnTo,
        nativeFork: handoff?.nativeFork,
        contextHandoff: handoff !== undefined,
        freshWorkspace: event.payload.freshContext || handoff?.freshWorkspace,
        ...(!source && message.attachments !== undefined
          ? { attachments: message.attachments }
          : {}),
        // Delegated launches carry their selection on the child thread.
        // Send its options with the turn too. A provider can reset session
        // defaults when applying the turn's interaction mode.
        ...(source ||
        handoff ||
        selected ||
        (event.payload.creationSource === "delegation" && selection.options?.length)
          ? { modelSelection: selection }
          : {}),
        interactionMode: event.payload.interactionMode,
        createdAt: event.payload.createdAt,
      }),
    );
    if (!sendTurnRequest) return;

    // Domain delivery and provider setup run independently. Join the snapshot
    // before claiming the send, while queued cancellation can still win.
    yield* checkpoints.prepareBaseline(thread.id, event.payload.createdAt);

    // Keep the handoff and run pending during provider setup. Only the
    // adapter knows when it is about to write history or offer a prompt.
    const ready = yield* Deferred.make<void>();
    let claimed = false;
    const onPromptOffer = yield* Effect.cached(
      Effect.gen(function* () {
        if (
          !(yield* prepare(
            outbox.claim(
              event,
              selected ?? thread.modelSelection,
              sendTurnRequest.session.runtimeMode,
              sendTurnRequest.session.workspace,
              sendTurnRequest.nativeThreadId,
              handoff?.consume ? handoff.id : undefined,
              sendTurnRequest.nativeThreadId && (!handoff || handoff.consume)
                ? sendTurnRequest.session.identity
                : undefined,
              sendTurnRequest.previousRunId,
              transfer?.id,
              handoff?.consume && sendTurnRequest.exchangeCount
                ? handoff.positions.slice(0, sendTurnRequest.exchangeCount)
                : undefined,
            ),
          ))
        ) {
          if (event.metadata.delegatedCompletion?.questionIds)
            yield* finishStart(event, "cancelled");
          return yield* Effect.interrupt;
        }
        claimed = true;
        yield* Deferred.succeed(ready, undefined);
      }),
    );
    const sending = yield* Effect.gen(function* () {
      // Stop may already have committed while the workspace snapshot was pending.
      if (!(yield* prepare(outbox.isPending(event)))) return yield* Effect.interrupt;
      return yield* providerService.sendTurn(sendTurnRequest.request, onPromptOffer);
    }).pipe(
      // A reused native ID would immediately reconcile against the old
      // checkpoint and release the waiting queue into an unknown turn.
      Effect.tap((result) =>
        Effect.gen(function* () {
          if (
            !event.payload.restartAttemptOrdinal ||
            !(yield* outbox.restart.isSuperseded(thread.id, result.turnId))
          )
            return;
          return yield* new ProviderAdapterRequestError({
            provider: thread.session?.providerName ?? selection.instanceId,
            method: "turn/start",
            detail:
              "The provider reused a previous turn ID. Check the session before resuming the queue.",
          });
        }),
      ),
      Effect.onExit((exit) =>
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          ? Effect.void
          : finishStart(
              event,
              Exit.isSuccess(exit) ? { turnId: exit.value.turnId } : "failed",
              claimed ? "running" : "pending",
            ),
      ),
      Effect.catchCause(recoverTurnStartFailure),
      Effect.ensuring(Deferred.succeed(ready, undefined)),
      Effect.forkScoped,
    );
    // Serialize setup for this thread without holding the worker while
    // the provider answers. A cancelled row cannot win the claim above.
    preparingPrompts.set(
      thread.id,
      outbox.isCancelled(event).pipe(
        Effect.flatMap((cancelled) => (cancelled ? Fiber.interrupt(sending) : Effect.void)),
        Effect.catch((cause) =>
          Effect.logWarning("Could not check pending prompt cancellation", {
            threadId: thread.id,
            cause,
          }),
        ),
      ),
    );
    yield* Deferred.await(ready).pipe(
      Effect.ensuring(Effect.sync(() => preparingPrompts.delete(thread.id))),
    );
    if (claimed && renameAfterClaim) yield* renameAfterClaim.pipe(Effect.forkScoped);
  });

  // A cancellation can commit while setup is waiting on the provider. This
  // worker runs after setup for the same thread. Clear the temporary starting
  // status only if that session is idle and no other run has been assigned to it.
  const reconcileCancelledSetup = Effect.fn("reconcileCancelledSetup")(function* (
    threadId: ThreadId,
    createdAt: string,
  ) {
    const session = (yield* resolveThreadShell(threadId))?.session;
    if (session?.status !== "starting" || session.activeTurnId !== null) return;
    const live = (yield* providerService.listSessions()).find(
      (candidate) =>
        candidate.threadId === threadId &&
        candidate.providerInstanceId === session.providerInstanceId,
    );
    if (live?.status !== "ready" || live.activeTurnId !== undefined) return;
    if (yield* outbox.runs.hasAssignedTurn(threadId)) return;
    yield* setThreadSession({
      threadId,
      session: { ...session, status: "ready", updatedAt: createdAt },
      createdAt,
    });
  });

  const processRestart = Effect.fn("ProviderCommandReactor.processRestart")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.message-sent" }>,
  ) {
    const { threadId, restart } = event.payload;
    if (!restart) return;
    const failure = Effect.fn("ProviderCommandReactor.restartFailure")(function* (detail: string) {
      if (!(yield* outbox.restart.fail(event.eventId, detail)).length) return;
      yield* orchestrationEngine.dispatch({
        threadId,
        type: "thread.activity.append",
        commandId: yield* serverCommandId("restart-failure"),
        createdAt: event.occurredAt,
        activity: restartFailureActivity(
          event.eventId,
          event.payload.messageId,
          event.occurredAt,
          detail,
        ),
      });
    });
    // Do not interrupt the source until the destination is ready to accept a handoff.
    if (restart.sourceProviderInstanceId && restart.modelSelection) {
      const destination = restart.modelSelection.instanceId;
      const target = (yield* providerRegistry.getProviders).find(
        (p) => p.instanceId === destination,
      );
      if (!target || !isRestartProviderAvailable(target))
        return yield* failure(
          "Select an available provider instance. The current turn was left running.",
        );
      const available = yield* providerService.getInstanceInfo(destination).pipe(
        Effect.flatMap((info) =>
          info.enabled && isProviderDriverKind(info.driverKind)
            ? providerService.getCapabilities(destination).pipe(Effect.as(true))
            : Effect.succeed(false),
        ),
        Effect.timeout("10 seconds"),
        Effect.catch(() => Effect.succeed(false)),
      );
      if (!available)
        return yield* failure(
          "The destination provider is unavailable. The current turn was left running.",
        );
    }
    const active = yield* outbox.restart.claim(event);
    if (active === undefined) return;
    const live = (yield* providerService.listSessions()).find((s) => s.threadId === threadId);
    if (
      !active ||
      !live ||
      live.providerInstanceId !== active.instanceId ||
      live.status !== "running" ||
      live.activeTurnId !== restart.turnId ||
      (active.nativeThreadId !== null && nativeThreadIdForSession(live) !== active.nativeThreadId)
    )
      return yield* failure("The provider session changed before the restart.");
    const result = yield* Effect.exit(
      providerService
        .interruptTurn({ threadId, turnId: restart.turnId })
        .pipe(Effect.timeout("30 seconds")),
    );
    if (Exit.isFailure(result)) {
      if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.interrupt;
      return yield* failure(formatFailureDetail(result.cause));
    }
    // Interrupt acceptance is not a terminal signal. The session event
    // transaction releases the replacement or retires the request first.
    yield* Effect.sleep("30 seconds").pipe(
      Effect.andThen(
        failure(
          "The provider did not confirm the end of the previous turn. Check the conversation before resending.",
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not retire timed out restart", {
              threadId,
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forkScoped,
    );
  });

  const processSteer = Effect.fn("processSteer")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.message-sent" }>,
  ) {
    const { threadId, turnId, text, messageId, attachments } = event.payload;
    const active = yield* outbox.steering.claim(event);
    if (active === undefined) return;
    const failure = Effect.fn("failSteer")(function* (detail: string) {
      yield* outbox.steering.finish(event, detail);
      yield* appendProviderFailureActivity({
        threadId,
        turnId,
        kind: "provider.turn.steer.failed",
        summary: "Could not steer the active turn",
        detail,
        createdAt: event.occurredAt,
      });
    });
    if (!active) return yield* failure("The target run changed before delivery.");
    const result = yield* Effect.exit(
      providerService.sendTurn({
        threadId,
        modelSelection: active.modelSelection,
        steer: {
          expectedTurnId: active.turnId,
          clientUserMessageId: messageId,
          direct:
            event.metadata.origin?.surface !== undefined && event.metadata.origin.surface !== "cli",
          ...(active.nativeThreadId ? { nativeThreadId: active.nativeThreadId } : {}),
        },
        ...(text.trim() ? { input: text } : {}),
        attachments: attachments ?? [],
      }),
    );
    if (Exit.isFailure(result)) {
      if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.interrupt;
      // The provider already named this unsent message in turn.completed.
      // Let that event restore its position without a second failure notice.
      if (!findProviderAdapterRequestError(result.cause)?.reportedUnread)
        return yield* failure(formatFailureDetail(result.cause));
    }
    yield* outbox.steering.finish(event);
  });

  const processTurnInterruptRequested = Effect.fn("processTurnInterruptRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.turn-interrupt-requested" }>,
  ) {
    const { threadId, runId, turnId } = event.payload;
    const stillTargeted = () =>
      runId === undefined
        ? Effect.succeed(true)
        : outbox.runs.activeRunId(threadId, turnId).pipe(Effect.map((active) => active === runId));
    const thread = yield* resolveThreadShell(event.payload.threadId);
    if (!thread) {
      return;
    }
    const session = thread.session;
    if (turnId !== undefined && session?.activeTurnId !== turnId) return;
    if (!session || session.status === "stopped") {
      return yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.turn.interrupt.failed",
        summary: "Provider turn interrupt failed",
        detail: "No active provider session is bound to this thread.",
        turnId: event.payload.turnId ?? null,
        createdAt: event.payload.createdAt,
      });
    }

    const recoverInterruptFailure = (cause: Cause.Cause<unknown>) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.interrupt;
      }

      const detail = formatFailureDetail(cause);
      return Effect.gen(function* () {
        const latestThread = yield* resolveThreadShell(event.payload.threadId);
        const latestSession = latestThread?.session;
        if (
          !latestSession ||
          latestSession.status === "stopped" ||
          latestSession.status === "ready" ||
          (event.payload.turnId !== undefined &&
            latestSession.activeTurnId !== null &&
            latestSession.activeTurnId !== event.payload.turnId)
        ) {
          return;
        }

        if (!(yield* stillTargeted())) return;
        yield* providerService.stopSession({ threadId: event.payload.threadId }).pipe(
          Effect.catchCause((stopCause) => {
            if (Cause.hasInterruptsOnly(stopCause)) {
              return Effect.interrupt;
            }
            return Effect.logWarning(
              "provider command reactor failed to stop session after interrupt failure",
              {
                threadId: event.payload.threadId,
                cause: Cause.pretty(stopCause),
                originalCause: Cause.pretty(cause),
              },
            );
          }),
        );
        const stoppedThread = yield* resolveThreadShell(event.payload.threadId);
        const stoppedSession = stoppedThread?.session;
        if (
          !stoppedSession ||
          stoppedSession.status === "stopped" ||
          stoppedSession.status === "ready" ||
          (event.payload.turnId !== undefined &&
            stoppedSession.activeTurnId !== null &&
            stoppedSession.activeTurnId !== event.payload.turnId)
        ) {
          return;
        }

        yield* setThreadSession({
          threadId: event.payload.threadId,
          session: {
            ...stoppedSession,
            status: "stopped",
            activeTurnId: null,
            lastError: detail,
            updatedAt: event.payload.createdAt,
          },
          createdAt: event.payload.createdAt,
        });
        yield* appendProviderFailureActivity({
          threadId: event.payload.threadId,
          kind: "provider.turn.interrupt.failed",
          summary: "Provider turn interrupt failed",
          detail,
          turnId: event.payload.turnId ?? null,
          createdAt: event.payload.createdAt,
        });
      });
    };

    // Only a verified V2 attempt proves the adapter's native turn ID.
    // Legacy controls also stop background work without a running turn.
    if (!(yield* stillTargeted())) return;
    yield* providerService
      .interruptTurn({ threadId, ...(runId !== undefined ? { turnId } : {}) })
      .pipe(Effect.catchCause(recoverInterruptFailure));
  });

  const processApprovalResponseRequested = Effect.fn("processApprovalResponseRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.approval-response-requested" }>,
  ) {
    const thread = yield* resolveThreadShell(event.payload.threadId);
    if (!thread) {
      return;
    }
    const hasSession = thread.session && thread.session.status !== "stopped";
    if (!hasSession) {
      return yield* appendProviderFailureActivity({
        threadId: event.payload.threadId,
        kind: "provider.approval.respond.failed",
        summary: "Provider approval response failed",
        detail: "No active provider session is bound to this thread.",
        turnId: null,
        createdAt: event.payload.createdAt,
        requestId: event.payload.requestId,
      });
    }

    yield* providerService
      .respondToRequest({
        threadId: event.payload.threadId,
        requestId: event.payload.requestId,
        decision: event.payload.decision,
      })
      .pipe(
        Effect.catchCause((cause) =>
          appendProviderFailureActivity({
            threadId: event.payload.threadId,
            kind: "provider.approval.respond.failed",
            summary: "Provider approval response failed",
            detail: isUnknownPendingApprovalRequestError(cause)
              ? stalePendingRequestDetail("approval", event.payload.requestId)
              : Cause.pretty(cause),
            turnId: null,
            createdAt: event.payload.createdAt,
            requestId: event.payload.requestId,
          }),
        ),
      );
  });

  const processUserInputResponseRequested = Effect.fn("processUserInputResponseRequested")(
    function* (
      event: Extract<ProviderIntentEvent, { type: "thread.user-input-response-requested" }>,
    ) {
      if (event.payload.asMessage) return;
      if (event.metadata.delegatedAnswer && !(yield* taskQuestions.current(event.eventId))) return;
      if (event.metadata.peerAnswer && !(yield* taskQuestions.received.current(event.eventId)))
        return;

      const thread = yield* resolveThreadShell(event.payload.threadId);
      if (!thread) {
        return;
      }
      const hasSession = thread.session && thread.session.status !== "stopped";
      if (!hasSession) {
        return yield* appendProviderFailureActivity({
          threadId: event.payload.threadId,
          kind: "provider.user-input.respond.failed",
          summary: "Provider user input response failed",
          detail: "No active provider session is bound to this thread.",
          turnId: null,
          createdAt: event.payload.createdAt,
          requestId: event.payload.requestId,
        });
      }

      yield* providerService
        .respondToUserInput({
          threadId: event.payload.threadId,
          requestId: event.payload.requestId,
          answers: event.payload.answers,
        })
        .pipe(
          Effect.catchCause((cause) =>
            appendProviderFailureActivity({
              threadId: event.payload.threadId,
              kind: "provider.user-input.respond.failed",
              summary: "Provider user input response failed",
              detail: isUnknownPendingUserInputRequestError(cause)
                ? stalePendingRequestDetail("user-input", event.payload.requestId)
                : Cause.pretty(cause),
              turnId: null,
              createdAt: event.payload.createdAt,
              requestId: event.payload.requestId,
            }),
          ),
        );
    },
  );

  const processSessionStopRequested = Effect.fn("processSessionStopRequested")(function* (
    event: Extract<ProviderIntentEvent, { type: "thread.session-stop-requested" }>,
  ) {
    const { threadId, archivedAt } = event.payload;
    const thread = archivedAt
      ? yield* projectionSnapshotQuery
          .getThreadShellById(threadId, { includeArchived: true })
          .pipe(Effect.map(Option.getOrUndefined))
      : yield* resolveThreadShell(threadId);
    if (!thread || (archivedAt && thread.archivedAt !== archivedAt)) return;

    const now = event.payload.createdAt;
    if (thread.session && thread.session.status !== "stopped") {
      yield* providerService.stopSession({ threadId: thread.id });
    }

    yield* setThreadSession({
      threadId: thread.id,
      session: {
        threadId: thread.id,
        status: "stopped",
        providerName: thread.session?.providerName ?? null,
        ...(thread.session?.providerInstanceId !== undefined
          ? { providerInstanceId: thread.session.providerInstanceId }
          : {}),
        runtimeMode: thread.session?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        activeTurnId: null,
        lastError: thread.session?.lastError ?? null,
        updatedAt: now,
      },
      createdAt: now,
    });
  });

  const processDomainEvent = Effect.fn("processDomainEvent")(function* (
    event: ProviderIntentEvent,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration.event_type": event.type,
      "orchestration.thread_id": event.payload.threadId,
      ...(event.commandId ? { "orchestration.command_id": event.commandId } : {}),
    });
    yield* increment(orchestrationEventsProcessedTotal, {
      eventType: event.type,
    });
    switch (event.type) {
      case "thread.meta-updated":
        if (event.payload.workspaceMove) {
          const threadId = event.payload.threadId;
          threadModelSelections.delete(threadId);
          if (
            (yield* providerService.listSessions()).some((session) => session.threadId === threadId)
          )
            yield* providerService.stopSession({ threadId });
          return;
        }
        if (
          event.payload.modelSelection &&
          !event.payload.providerSwitch &&
          providerService.applyModelSelection
        ) {
          const { threadId, modelSelection } = event.payload;
          const thread = yield* resolveThread(threadId);
          if (
            thread &&
            canUpdateLiveClaudeModel(thread, modelSelection) &&
            !thread.archivedAt &&
            !thread.deletedAt &&
            !thread.providerSwitchTarget &&
            modelSelectionsEqual(thread.modelSelection, modelSelection)
          ) {
            threadModelSelections.set(threadId, modelSelection);
            yield* providerService.applyModelSelection(threadId, modelSelection);
          }
        }
        if (event.payload.queueMove || event.payload.queueRelease)
          yield* advanceQueue(event.payload.threadId);
        else if (event.payload.regenerateTitle) yield* threadTitleRegenerationWorker.enqueue(event);
        return;
      case "thread.runtime-mode-set": {
        const thread = yield* resolveThreadShell(event.payload.threadId);
        if (!thread?.session || thread.session.status === "stopped") {
          return;
        }
        if (yield* outbox.handoffs.pending(thread.id)) return;
        const cachedModelSelection = threadModelSelections.get(event.payload.threadId);
        yield* ensureSessionForThread(
          event.payload.threadId,
          event.occurredAt,
          cachedModelSelection !== undefined ? { modelSelection: cachedModelSelection } : {},
        );
        return;
      }
      case "thread.session-set":
        yield* advanceQueue(event.payload.threadId);
        return;
      case "thread.message-sent":
        if (event.payload.restart) yield* processRestart(event);
        else yield* processSteer(event);
        return;
      case "thread.turn-start-requested":
        if (event.payload.queueAfterActive) {
          yield* advanceQueue(event.payload.threadId);
          return;
        }
        if (yield* outbox.isPending(event)) {
          yield* processTurnStartRequested(event).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                ? finishStart(event, "failed")
                : Effect.void,
            ),
          );
        }
        return;
      case "thread.turn-interrupt-requested":
        if (event.payload.queuedMessageId !== undefined) {
          yield* reconcileCancelledSetup(event.payload.threadId, event.payload.createdAt);
          yield* advanceQueue(event.payload.threadId);
        } else {
          yield* processTurnInterruptRequested(event);
        }
        return;
      case "thread.approval-response-requested":
        yield* processApprovalResponseRequested(event);
        return;
      case "thread.user-input-response-requested":
        yield* processUserInputResponseRequested(event);
        return;
      case "thread.session-stop-requested":
        yield* processSessionStopRequested(event);
        return;
    }
  });

  const processDomainEventSafely = (event: ProviderIntentEvent) =>
    processDomainEvent(event).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.logWarning("provider command reactor failed to process event", {
          eventType: event.type,
          cause: Cause.pretty(cause),
        });
      }),
    );

  const worker = yield* makeThreadCommandExecutor;

  const start: ProviderCommandReactorShape["start"] = Effect.fn("start")(function* () {
    const interruptedTitleRegenerations = yield* findInterruptedThreadTitleRegenerations().pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.logWarning(
          "provider command reactor failed to find interrupted title regenerations",
          { cause: Cause.pretty(cause) },
        ).pipe(Effect.as([]));
      }),
    );
    const processEvent = Effect.fn("processEvent")(function* (event: OrchestrationEvent) {
      yield* taskStops.onEvent(event);
      if (
        event.type === "thread.session-set" ||
        event.type === "thread.turn-diff-completed" ||
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.unsnoozed" ||
        (event.type === "thread.activity-appended" &&
          event.payload.activity.kind === "user-input.requested")
      ) {
        yield* taskNotifications.schedule;
      }
      if (
        event.type === "thread.meta-updated" &&
        (event.payload.toolOverrides || event.payload.workspaceMove)
      ) {
        // Recheck the committed projection without blocking other threads.
        const relay = readMcpProviderSession(event.payload.threadId)?.relay;
        if (relay?.active) yield* relay.refresh.pipe(Effect.forkScoped);
      }
      if (
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.session-stop-requested" ||
        event.type === "thread.archived" ||
        event.type === "thread.deleted" ||
        event.type === "thread.reverted"
      ) {
        // Do not interrupt the thread worker itself. Only a committed
        // cancellation of this exact outbox entry may stop its adapter.
        const cancel = preparingPrompts.get(event.payload.threadId);
        if (cancel) yield* cancel.pipe(Effect.forkScoped);
      }
      if (
        (event.type === "thread.meta-updated" &&
          (event.payload.workspaceMove !== undefined ||
            (event.payload.modelSelection !== undefined && !event.payload.providerSwitch) ||
            event.payload.regenerateTitle === true ||
            event.payload.queueMove !== undefined ||
            event.payload.queueRelease !== undefined)) ||
        event.type === "thread.runtime-mode-set" ||
        (event.type === "thread.session-set" &&
          event.payload.session.status !== "starting" &&
          (event.payload.session.status !== "running" ||
            (isSteeringProvider(event.payload.session.providerName) &&
              event.payload.session.activeTurnId !== null))) ||
        (event.type === "thread.message-sent" &&
          (event.payload.steerTargetRunId !== undefined || event.payload.restart !== undefined)) ||
        event.type === "thread.turn-start-requested" ||
        event.type === "thread.turn-interrupt-requested" ||
        event.type === "thread.approval-response-requested" ||
        event.type === "thread.user-input-response-requested" ||
        event.type === "thread.session-stop-requested"
      ) {
        return yield* worker.run(event.payload.threadId, processDomainEventSafely(event));
      }
    });

    // Subscribe before returning, even while event handling waits for server activation.
    const domainEvents = yield* orchestrationEngine.subscribeDomainEvents;
    const through = yield* orchestrationEngine.latestSequence;
    yield* taskNotifications.start();
    yield* forkParked(
      Effect.andThen(
        Effect.andThen(taskStops.recover, recovery.recover(through, processEvent)),
        Stream.runForEach(domainEvents, processEvent),
      ),
    );

    // Title regeneration stays transient. Correlated completions only clear the request
    // captured here, leaving any newer request untouched.
    const clearInterrupted = clearInterruptedThreadTitleRegenerations(
      interruptedTitleRegenerations,
    ).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.logWarning(
          "provider command reactor failed to clear interrupted title regenerations",
          {
            cause: Cause.pretty(cause),
          },
        );
      }),
    );
    const activation = yield* ServerActivation;
    if (activation === undefined) {
      yield* clearInterrupted;
    } else {
      yield* forkParked(clearInterrupted);
    }
  });

  return {
    start,
    drain: Effect.gen(function* () {
      yield* worker.drain;
      yield* threadTitleRegenerationWorker.drain;
    }),
  } satisfies ProviderCommandReactorShape;
});

export const ProviderCommandReactorLive = Layer.effect(ProviderCommandReactor, make);
