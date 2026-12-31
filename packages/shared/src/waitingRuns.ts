import { codexSteerBlock } from "./composerInlineTokens.ts";
import { modelSelectionsEqual } from "./model.ts";
import type {
  OrchestrationThread,
  OrchestrationEvent,
  ChatAttachment,
  UploadChatAttachment,
  RunId,
} from "@notcodex/contracts";

export function isNativeResumeProvider(provider: string | null | undefined) {
  return provider === "codex" || provider === "claudeAgent" || provider === "opencode";
}

export function isSteeringProvider(provider: string | null | undefined) {
  return provider === "codex" || provider === "claudeAgent";
}

type SteeringCapabilities = {
  readonly codexActiveSteering?: boolean;
  readonly claudeActiveSteering?: boolean;
  readonly claudeSteerModelSelection?: boolean;
};

export function supportsActiveSteering(
  provider: string | null | undefined,
  capabilities?: SteeringCapabilities,
  selection?: {
    current: OrchestrationThread["modelSelection"];
    requested: OrchestrationThread["modelSelection"];
  },
) {
  if (
    selection &&
    !canSteerWithModel(
      provider,
      selection.current,
      selection.requested,
      capabilities?.claudeSteerModelSelection === true,
    )
  )
    return false;
  return provider === "codex"
    ? capabilities?.codexActiveSteering === true
    : provider === "claudeAgent" && capabilities?.claudeActiveSteering === true;
}

// Claude holds a slash command for a separate turn even with attachments.
// A second slash in the first word identifies a path supplied as literal text.
export function startsWithClaudePath(text: string) {
  return /^\/[^\s/]*\//u.test(text.trimStart());
}

export type SteerBlock = "provider" | "command" | "skill";

/** Why this text cannot join the running turn, or null when it can. */
export function steerBlockReason(
  provider: string | null,
  text: string,
  hasAttachments = false,
): SteerBlock | null {
  if (!isSteeringProvider(provider)) return "provider";
  if (provider === "claudeAgent") {
    const trimmed = text.trimStart();
    if (trimmed.startsWith("/") && !startsWithClaudePath(trimmed)) return "command";
  }
  return codexSteerBlock(text, hasAttachments);
}

export function canSteerMessage(provider: string | null, text: string, hasAttachments = false) {
  return steerBlockReason(provider, text, hasAttachments) === null;
}

/**
 * Explains a queued message without a Steer action. The text stays neutral about
 * the cause, because "$HOME" also reads as a skill.
 */
export function waitingTurnHint(
  reason: SteerBlock | "fresh-context" | null | undefined,
  position: number,
): string | null {
  if (!reason || reason === "provider") return null;
  return position === 0 ? "Sends when this turn ends" : "Sends in its own turn";
}

export function canSteerWithModel(
  provider: string | null | undefined,
  current: OrchestrationThread["modelSelection"],
  requested: OrchestrationThread["modelSelection"],
  allowClaudeChange = true,
) {
  return (
    (allowClaudeChange &&
      provider === "claudeAgent" &&
      current.instanceId === requested.instanceId) ||
    modelSelectionsEqual(current, requested)
  );
}

// Capture the turn from the rendered thread before async uploads or a
// reconnect. A delivery must never retarget the next turn on that thread.
export function activeSteerTarget(
  thread: Pick<
    OrchestrationThread,
    "modelSelection" | "session" | "runtimeMode" | "interactionMode"
  >,
  send: Pick<OrchestrationThread, "modelSelection" | "runtimeMode" | "interactionMode"> & {
    text: string;
    hasAttachments?: boolean;
  },
  capabilities: SteeringCapabilities | undefined,
) {
  const session = thread.session;
  return session?.status === "running" &&
    supportsActiveSteering(session.providerName, capabilities, {
      current: thread.modelSelection,
      requested: send.modelSelection,
    }) &&
    session.providerInstanceId === send.modelSelection.instanceId &&
    thread.runtimeMode === send.runtimeMode &&
    thread.interactionMode === send.interactionMode &&
    canSteerMessage(session.providerName, send.text, send.hasAttachments)
    ? (session.activeTurnId ?? undefined)
    : undefined;
}

// Repairing or moving the folder is precisely what makes an undelivered
// prompt usable again. Changing providers still invalidates it.
export function invalidatesUnsentRun(event: OrchestrationEvent): boolean {
  if (event.type === "thread.meta-updated")
    return event.payload.providerSwitch === true || event.payload.queueRelease !== undefined;
  return invalidatesPreparedRun(event);
}

/** A retry belongs to one failed setup, never to a later send or workspace. */
export function invalidatesPreparedRun(event: OrchestrationEvent): boolean {
  switch (event.type) {
    case "thread.turn-start-requested":
      return !event.payload.queueAfterActive;
    case "thread.meta-updated":
      return (
        event.payload.branch !== undefined ||
        event.payload.worktreePath !== undefined ||
        event.payload.providerSwitch === true ||
        event.payload.queueRelease !== undefined
      );
    case "thread.session-set":
      return (
        event.payload.session.status === "running" || event.payload.session.status === "starting"
      );
    case "thread.created":
    case "thread.archived":
    case "thread.deleted":
    case "thread.reverted":
    case "thread.session-stop-requested":
      return true;
    case "thread.turn-interrupt-requested":
      return event.payload.turnId === undefined && event.payload.queuedMessageId === undefined;
    default:
      return false;
  }
}

/** Use stable run IDs across reconnects. A null destination means the end. */
export function moveWaitingRun<T extends { readonly runId: RunId }>(
  runs: readonly T[],
  move: { readonly runId: RunId; readonly beforeRunId: RunId | null },
): readonly T[] | null {
  const from = runs.findIndex((run) => run.runId === move.runId);
  if (from < 0 || move.runId === move.beforeRunId) return null;
  const to =
    move.beforeRunId === null
      ? runs.length
      : runs.findIndex((run) => run.runId === move.beforeRunId);
  if (to < 0) return null;
  if (from + 1 === to) return runs;
  const reordered = [...runs];
  reordered.splice(from, 1);
  reordered.splice(from < to ? to - 1 : to, 0, runs[from]!);
  return reordered;
}

/** The selected message goes first, and all its neighbors keep their relative order. */
export function releaseWaitingRuns<
  T extends { readonly runId: RunId; readonly queueHeld?: boolean },
>(runs: readonly T[], selected?: RunId) {
  const first = runs[0];
  const ordered =
    selected && first && selected !== first.runId
      ? (moveWaitingRun(runs, { runId: selected, beforeRunId: first.runId }) ?? runs)
      : runs;
  return ordered.map((run) => ({ ...run, queueHeld: false }));
}

/** A provider may retry an incomplete assistant item within the same turn. */
export function withdrawAssistantMessage(
  thread: Pick<OrchestrationThread, "messages" | "latestTurn" | "checkpoints">,
  { turnId, messageId }: Extract<OrchestrationEvent, { type: "thread.message-sent" }>["payload"],
) {
  if (!turnId) return {};
  const latest = thread.latestTurn;
  return {
    messages: thread.messages.filter(
      (m) => m.role !== "assistant" || m.id !== messageId || m.turnId !== turnId,
    ),
    latestTurn:
      latest && latest.turnId === turnId && latest.assistantMessageId === messageId
        ? { ...latest, assistantMessageId: null }
        : latest,
    checkpoints: thread.checkpoints.map((c) =>
      c.turnId === turnId && c.assistantMessageId === messageId
        ? { ...c, assistantMessageId: null }
        : c,
    ),
  };
}

/** Empty stream completions keep accumulated text. A queued file-only edit explicitly clears it. */
export function projectMessageText(
  previous: string,
  payload: {
    readonly streaming: boolean;
    readonly text: string;
    readonly editedQueuedRunId?: RunId | undefined;
  },
): string {
  if (payload.streaming) return previous + payload.text;
  return payload.editedQueuedRunId !== undefined || payload.text.length > 0
    ? payload.text
    : previous;
}

// Check source IDs before claiming pending uploads, which creates a new ID for each copy.
export function hasDuplicateQueuedAttachments(
  files: readonly (ChatAttachment | UploadChatAttachment)[],
): boolean {
  const ids = new Set<string>();
  for (const file of files) {
    if ("dataUrl" in file) continue;
    if (ids.has(file.id)) return true;
    ids.add(file.id);
  }
  return false;
}
