import { isTransportConnectionErrorMessage } from "@notcodex/client-runtime/errors";
import type { EnvironmentShellStatus } from "@notcodex/client-runtime/state/shell";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  MessageId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  ProviderInstanceId,
  RuntimeMode,
  ThreadId,
  TurnId,
  type ModelSelection as ModelSelectionType,
  type ProjectId as ProjectIdType,
  type ProviderInteractionMode as ProviderInteractionModeType,
  type RuntimeMode as RuntimeModeType,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";

import { DraftComposerAttachmentSchema } from "../lib/composer-image-schema";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";

const THREAD_OUTBOX_SCHEMA_VERSION = 3;
// Older readers ignore unknown versions. Never let one interpret an explicit
// wait as a steering command. Ordinary sends stay readable by those clients.
const WAITING_MESSAGE_SCHEMA_VERSION = 4;
const WAITING_IMAGE_SCHEMA_VERSION = 5;
const STEER_SCHEMA_VERSION = 6;
// A restart must never degrade to live steering on a downgraded client.
const RESTART_SCHEMA_VERSION = 7;
// Earlier clients must not drop the confirmed source of a provider transfer.
const TRANSFER_SCHEMA_VERSION = 8;
// Older clients must never strip the fresh-session intent and resume a conversation.
const FRESH_SCHEMA_VERSION = 9;
// A downgrade must never send the prompt without the requested compaction.
const COMPACT_SCHEMA_VERSION = 10;
const THREAD_OUTBOX_MAX_RETRY_DELAY_MS = 16_000;

const QueuedThreadCreationSchema = Schema.Struct({
  projectId: ProjectId,
  // Snapshot of the project's display metadata so a pending task stays
  // presentable in the thread list even when the project shell is not loaded.
  projectTitle: Schema.optional(Schema.String),
  projectCwd: Schema.optional(Schema.String),
  workspaceMode: Schema.Literals(["local", "worktree"]),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  startFromOrigin: Schema.optional(Schema.Boolean),
});

export const QueuedThreadMessageSchema = Schema.Struct({
  schemaVersion: Schema.Literals([
    1,
    2,
    THREAD_OUTBOX_SCHEMA_VERSION,
    WAITING_MESSAGE_SCHEMA_VERSION,
    WAITING_IMAGE_SCHEMA_VERSION,
    STEER_SCHEMA_VERSION,
    RESTART_SCHEMA_VERSION,
    TRANSFER_SCHEMA_VERSION,
    FRESH_SCHEMA_VERSION,
    COMPACT_SCHEMA_VERSION,
  ]),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  commandId: CommandId,
  messageDispatchSource: Schema.optionalKey(Schema.Literal("mobile")),
  modelSelectionCommand: Schema.optionalKey(Schema.Literal(true)),
  steerTurnId: Schema.optionalKey(TurnId),
  restartActive: Schema.optionalKey(Schema.Literal(true)),
  sourceProviderInstanceId: Schema.optionalKey(ProviderInstanceId),
  compactBeforeSend: Schema.optionalKey(TurnId),
  freshContext: Schema.optionalKey(Schema.Literal(true)),
  queueAfterActive: Schema.optionalKey(Schema.Literal(true)),
  text: Schema.String,
  attachments: Schema.Array(DraftComposerAttachmentSchema),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  // Present when the queued item creates a brand-new thread (pending task)
  // instead of appending a turn to an existing one.
  creation: Schema.optional(QueuedThreadCreationSchema),
  createdAt: IsoDateTime,
}).check(
  Schema.makeFilter((message) => {
    if (message.compactBeforeSend || message.schemaVersion === COMPACT_SCHEMA_VERSION)
      return (
        (message.schemaVersion === COMPACT_SCHEMA_VERSION &&
          !!message.compactBeforeSend &&
          message.queueAfterActive &&
          message.messageDispatchSource === "mobile" &&
          !!message.modelSelection &&
          !message.modelSelectionCommand &&
          !message.freshContext &&
          !message.creation &&
          !message.steerTurnId &&
          !message.restartActive &&
          !message.sourceProviderInstanceId &&
          !message.text.trimStart().startsWith("/") &&
          (message.text.trim().length > 0 || message.attachments.length > 0)) ||
        "Compaction requires a queued follow-up in the same conversation."
      );
    if (message.freshContext || message.schemaVersion === FRESH_SCHEMA_VERSION)
      return (
        (message.schemaVersion === FRESH_SCHEMA_VERSION &&
          !!message.freshContext &&
          !message.creation &&
          !message.steerTurnId &&
          !message.restartActive &&
          !message.sourceProviderInstanceId &&
          (!message.queueAfterActive || message.messageDispatchSource === "mobile") &&
          (message.text.trim().length > 0 || message.attachments.length > 0)) ||
        "Fresh sessions need their own turn in an existing thread."
      );
    if (
      message.sourceProviderInstanceId &&
      (!message.restartActive ||
        !message.modelSelection ||
        message.sourceProviderInstanceId === message.modelSelection.instanceId)
    )
      return "A restart transfer requires distinct source and destination providers.";
    if (
      message.steerTurnId ||
      message.restartActive ||
      message.schemaVersion >= STEER_SCHEMA_VERSION
    )
      return (
        (message.schemaVersion ===
          (message.sourceProviderInstanceId
            ? TRANSFER_SCHEMA_VERSION
            : message.restartActive
              ? RESTART_SCHEMA_VERSION
              : STEER_SCHEMA_VERSION) &&
          !!message.steerTurnId &&
          !message.creation &&
          !message.modelSelectionCommand &&
          !message.queueAfterActive &&
          message.messageDispatchSource === "mobile" &&
          (message.text.trim().length > 0 || message.attachments.length > 0)) ||
        "Steering requires a target on an existing thread."
      );
    if (message.schemaVersion < WAITING_MESSAGE_SCHEMA_VERSION)
      return !message.queueAfterActive || "Waiting messages require a newer outbox version.";
    const hasAttachments = message.attachments.length > 0;
    return (
      (message.queueAfterActive &&
        message.messageDispatchSource === "mobile" &&
        !message.creation &&
        (hasAttachments
          ? message.schemaVersion === WAITING_IMAGE_SCHEMA_VERSION
          : message.schemaVersion === WAITING_MESSAGE_SCHEMA_VERSION &&
            message.text.trim().length > 0)) ||
      "Waiting messages require text or attachments for an existing thread and a compatible outbox version."
    );
  }),
);

const decodeStoredQueuedThreadMessage = Schema.decodeUnknownSync(QueuedThreadMessageSchema);
const encodeStoredQueuedThreadMessage = Schema.encodeUnknownSync(QueuedThreadMessageSchema);

export interface QueuedThreadCreation {
  readonly projectId: ProjectIdType;
  readonly projectTitle?: string;
  readonly projectCwd?: string;
  readonly workspaceMode: "local" | "worktree";
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly startFromOrigin?: boolean;
}

export interface QueuedThreadMessage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly commandId: CommandId;
  readonly messageDispatchSource?: "mobile";
  readonly modelSelectionCommand?: true;
  readonly compactBeforeSend?: TurnId;
  readonly freshContext?: true;
  readonly queueAfterActive?: true;
  readonly steerTurnId?: TurnId;
  readonly restartActive?: true;
  readonly sourceProviderInstanceId?: ProviderInstanceId;
  readonly text: string;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly modelSelection?: ModelSelectionType;
  readonly runtimeMode?: RuntimeModeType;
  readonly interactionMode?: ProviderInteractionModeType;
  readonly creation?: QueuedThreadCreation;
  readonly createdAt: string;
}

// Choose the command before the durable write. Recomputing it at delivery
// could reuse an acknowledged command ID for a different type after reconnect.
export function mobileMessageDispatchSource(
  supported: boolean | undefined,
  inlineImageCount: number,
  supportsQueuedImages = false,
): "mobile" | undefined {
  return supported === true && (inlineImageCount === 0 || supportsQueuedImages)
    ? "mobile"
    : undefined;
}

export interface ThreadSettingsSnapshot {
  readonly modelSelection: ModelSelectionType;
  readonly runtimeMode: RuntimeModeType;
  readonly interactionMode: ProviderInteractionModeType;
}

export function resolveQueuedThreadSettings(
  message: QueuedThreadMessage,
  thread: ThreadSettingsSnapshot,
): ThreadSettingsSnapshot {
  return {
    modelSelection: message.modelSelection ?? thread.modelSelection,
    runtimeMode: message.runtimeMode ?? thread.runtimeMode,
    interactionMode: message.interactionMode ?? thread.interactionMode,
  };
}

export { modelSelectionsEqual } from "@notcodex/shared/model";

export function encodeQueuedThreadMessage(message: QueuedThreadMessage): unknown {
  return encodeStoredQueuedThreadMessage({
    ...message,
    schemaVersion: message.compactBeforeSend
      ? COMPACT_SCHEMA_VERSION
      : message.freshContext
        ? FRESH_SCHEMA_VERSION
        : message.sourceProviderInstanceId
          ? TRANSFER_SCHEMA_VERSION
          : message.restartActive
            ? RESTART_SCHEMA_VERSION
            : message.steerTurnId
              ? STEER_SCHEMA_VERSION
              : message.queueAfterActive
                ? message.attachments.length > 0
                  ? WAITING_IMAGE_SCHEMA_VERSION
                  : WAITING_MESSAGE_SCHEMA_VERSION
                : THREAD_OUTBOX_SCHEMA_VERSION,
  });
}

export function decodeQueuedThreadMessage(value: unknown): QueuedThreadMessage {
  const { schemaVersion: _, ...message } = decodeStoredQueuedThreadMessage(value);
  return message;
}

export function groupQueuedThreadMessages(
  messages: ReadonlyArray<QueuedThreadMessage>,
): Record<string, ReadonlyArray<QueuedThreadMessage>> {
  const deduplicated = new Map<MessageId, QueuedThreadMessage>();
  for (const message of messages) {
    deduplicated.set(message.messageId, message);
  }

  const grouped: Record<string, Array<QueuedThreadMessage>> = {};
  for (const message of deduplicated.values()) {
    const threadKey = scopedThreadKey(message.environmentId, message.threadId);
    (grouped[threadKey] ??= []).push(message);
  }
  for (const queue of Object.values(grouped)) {
    queue.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }
  return grouped;
}

export function flattenQueuedThreadMessages(
  queues: Record<string, ReadonlyArray<QueuedThreadMessage>>,
): ReadonlyArray<QueuedThreadMessage> {
  return Object.values(queues).flat();
}

export function threadOutboxRetryDelayMs(attempt: number): number {
  return Math.min(1_000 * 2 ** Math.max(0, attempt - 1), THREAD_OUTBOX_MAX_RETRY_DELAY_MS);
}

export type ThreadOutboxDeliveryAction = "wait" | "remove" | "send";

export function resolveThreadOutboxDeliveryAction(input: {
  readonly isCreation: boolean;
  readonly threadExists: boolean;
  readonly shellStatus: EnvironmentShellStatus;
  readonly environmentConnected: boolean;
  readonly threadBusy: boolean;
  readonly messageDispatchSource?: "mobile" | undefined;
  readonly modelSelectionCommand?: boolean | undefined;
  readonly supportsModelSelectionCommand?: boolean | undefined;
  readonly supportsMessageDispatch?: boolean | undefined;
  readonly freshContext?: boolean | undefined;
  readonly supportsFreshContext?: boolean | undefined;
  readonly queueAfterActive?: boolean | undefined;
  readonly supportsQueueAfterActive?: boolean | undefined;
  readonly hasInlineImages?: boolean;
  readonly steerTurnId?: TurnId | undefined;
  readonly supportsSteering?: boolean | undefined;
  readonly restartActive?: boolean | undefined;
  readonly supportsRestart?: boolean | undefined;
  readonly sourceProviderInstanceId?: ProviderInstanceId | undefined;
  readonly supportsRestartWithProvider?: boolean | undefined;
  readonly supportsQueuedImages?: boolean | undefined;
}): ThreadOutboxDeliveryAction {
  if (
    input.sourceProviderInstanceId &&
    (!input.restartActive || !input.supportsRestartWithProvider)
  )
    return "wait";
  if (
    (input.steerTurnId || input.restartActive) &&
    (!input.steerTurnId ||
      input.isCreation ||
      input.queueAfterActive ||
      !input.messageDispatchSource ||
      !(input.restartActive ? input.supportsRestart : input.supportsSteering))
  )
    return "wait";
  if (input.queueAfterActive && (input.isCreation || !input.messageDispatchSource)) return "wait";
  if (input.isCreation) {
    // A pending task creates its thread on delivery. If the thread already
    // exists the creation command went through and only cleanup remains.
    if (input.threadExists) {
      return "remove";
    }
    // Wait for the shell to be live before sending: until the thread list has
    // synchronized, a previously delivered creation whose cleanup failed would
    // look missing and get re-issued, duplicating the thread.
    return input.environmentConnected && input.shellStatus === "live" ? "send" : "wait";
  }
  if (!input.threadExists) {
    return input.shellStatus === "live" ? "remove" : "wait";
  }
  // A server can be downgraded while the client is offline. Preserve the
  // queued command until its protocol is available again.
  if (input.freshContext && !input.supportsFreshContext) return "wait";
  if (input.modelSelectionCommand && !input.supportsModelSelectionCommand) return "wait";
  if (input.messageDispatchSource && !input.supportsMessageDispatch) return "wait";
  if (
    input.queueAfterActive &&
    (!input.supportsQueueAfterActive || (input.hasInlineImages && !input.supportsQueuedImages))
  )
    return "wait";
  return input.environmentConnected ? "send" : "wait";
}

/**
 * A queued creation can only be dispatched once its payload would pass server
 * validation; incomplete payloads stay pending until the user edits them.
 */
export function isQueuedThreadCreationSendable(message: QueuedThreadMessage): boolean {
  if (!message.creation) {
    return false;
  }
  if (message.text.trim().length === 0 || message.modelSelection === undefined) {
    return false;
  }
  return message.creation.workspaceMode !== "worktree" || Boolean(message.creation.branch);
}

function errorMessage(error: unknown): string | null {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    return typeof error.message === "string" ? error.message : null;
  }
  return typeof error === "string" ? error : null;
}

export function shouldRetryThreadOutboxDelivery(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "ConnectionTransientError"
  ) {
    return true;
  }
  return isTransportConnectionErrorMessage(errorMessage(error));
}

export type ThreadOutboxCommandStage = "settings-sync" | "start-turn";
export type ThreadOutboxFailureAction = "retry" | "discard";

export function resolveThreadOutboxFailureAction(input: {
  readonly stage: ThreadOutboxCommandStage;
  readonly error: unknown;
  readonly interrupted: boolean;
}): ThreadOutboxFailureAction {
  if (
    input.stage === "settings-sync" ||
    input.interrupted ||
    shouldRetryThreadOutboxDelivery(input.error)
  ) {
    return "retry";
  }
  return "discard";
}
