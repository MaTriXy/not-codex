import {
  EventId,
  type OpenCodeSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  RuntimeItemId,
  RuntimeRequestId,
  ThreadId,
  type ToolLifecycleItemType,
  TurnId,
  type UserInputQuestion,
} from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Schedule from "effect/Schedule";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { OpencodeClient, Part, PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2";
import { getModelSelectionStringOptionValue } from "@notcodex/shared/model";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { openCodeMcpServers } from "../../mcp/ManagedMcpServers.ts";
import * as McpProviderSession from "../../mcp/McpProviderSession.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { type OpenCodeAdapterShape } from "../Services/OpenCodeAdapter.ts";
import {
  buildOpenCodePermissionRules,
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  requireOpenCodeSessionApi,
  openCodeQuestionId,
  openCodeRuntimeErrorDetail,
  parseOpenCodeModelSlug,
  runOpenCodeSdk,
  toOpenCodeFileParts,
  toOpenCodePermissionReply,
  toOpenCodeQuestionAnswers,
  type OpenCodeServerConnection,
} from "../opencodeRuntime.ts";
import * as Option from "effect/Option";

const PROVIDER = ProviderDriverKind.make("opencode");
const OPENCODE_RESUME_VERSION = 1 as const;

function parseOpenCodeResume(raw: unknown): { readonly sessionId: string } | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== OPENCODE_RESUME_VERSION) return undefined;
  if (typeof record.sessionId !== "string" || record.sessionId.trim().length === 0) {
    return undefined;
  }
  return { sessionId: record.sessionId.trim() };
}

/** A missing session is the only resume failure that may safely start fresh. */
export function isOpenCodeNotFound(cause: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: Array<unknown> = [cause];
  for (let steps = 0; queue.length > 0 && steps < 32; steps += 1) {
    const node = queue.shift();
    if (node === null || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    const record = node as Record<string, unknown>;
    const response = record.response;
    const statuses = [
      record.status,
      record.statusCode,
      response !== null && typeof response === "object"
        ? (response as { readonly status?: unknown }).status
        : undefined,
    ].filter((status): status is number => typeof status === "number");
    if (statuses.includes(404)) return true;
    if (statuses.length > 0) continue;
    if (typeof record.name === "string" && record.name.toLowerCase() === "notfounderror") {
      return true;
    }
    for (const key of ["cause", "body", "error", "data"] as const) {
      if (record[key] !== undefined) queue.push(record[key]);
    }
  }
  return false;
}

/** Compare cwd spellings without splitting sessions on symlinks or dot segments. */
export function isSameOpenCodeDirectory(
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  left: string,
  right: string,
): Effect.Effect<boolean> {
  const lexicalLeft = path.resolve(left);
  const lexicalRight = path.resolve(right);
  if (lexicalLeft === lexicalRight) return Effect.succeed(true);
  const canonicalize = (lexical: string) =>
    fileSystem.realPath(lexical).pipe(Effect.orElseSucceed(() => lexical));
  return Effect.zipWith(
    canonicalize(lexicalLeft),
    canonicalize(lexicalRight),
    (canonicalLeft, canonicalRight) => canonicalLeft === canonicalRight,
  );
}

interface OpenCodeTurnSnapshot {
  readonly id: TurnId;
  readonly items: Array<unknown>;
}

type OpenCodeSubscribedEvent =
  Awaited<ReturnType<OpencodeClient["event"]["subscribe"]>> extends {
    readonly stream: AsyncIterable<infer TEvent>;
  }
    ? TEvent
    : never;

function trimText(value: string | undefined | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function openCodeEventSessionId(event: OpenCodeSubscribedEvent): string | undefined {
  const properties = "properties" in event ? event.properties : undefined;
  if (!properties || typeof properties !== "object") {
    return undefined;
  }

  const sessionID = (properties as { readonly sessionID?: unknown }).sessionID;
  if (typeof sessionID === "string") {
    return sessionID;
  }

  const info = (properties as { readonly info?: { readonly id?: unknown } }).info;
  return info && typeof info.id === "string" ? info.id : undefined;
}

function openCodeEventSessionTitle(event: OpenCodeSubscribedEvent): string | undefined {
  if (event.type !== "session.updated") {
    return undefined;
  }

  return trimText(event.properties.info.title);
}

const OpenCodeSessionStatusMap = Schema.Record(
  Schema.String,
  Schema.Struct({ type: Schema.String }),
);
const decodeOpenCodeSessionStatusMap = Schema.decodeUnknownOption(OpenCodeSessionStatusMap);

interface OpenCodeIdleReconciliation {
  readonly turnId: TurnId;
  readonly promptGeneration: number;
  raw: unknown;
  warned: boolean;
  dirty: boolean;
  fiber?: Fiber.Fiber<void, never>;
}

interface OpenCodePromptAdmission {
  readonly generation: number;
  readonly turnId: TurnId;
  readonly messageId: string;
  readonly priorAwaitingBusy: boolean;
  readonly priorIdle: { readonly turnId: TurnId; readonly raw: unknown } | undefined;
  idleDuringAdmission: { readonly turnId: TurnId; readonly raw: unknown } | undefined;
  idleObservedAfterMessage: boolean;
  messageObserved: boolean;
  busyObserved: boolean;
  idleStatusConfirmations: number;
  accepted: boolean;
  cancelled: boolean;
  readonly acceptance: Deferred.Deferred<void>;
  recoveryFiber?: Fiber.Fiber<void, never>;
  recoveryRaw: unknown;
}

interface OpenCodeCancellation {
  // A root acknowledgement releases the HTTP wait only. New prompts and
  // concurrent Stop requests wait on completion until all children settle.
  readonly rootStopped: Deferred.Deferred<void>;
  readonly turnId: TurnId | undefined;
  readonly completion: Deferred.Deferred<void, ProviderAdapterRequestError>;
  idle?: unknown;
}

interface OpenCodeSessionContext {
  readonly firstConnection: Deferred.Deferred<void, ProviderAdapterRequestError>;
  cancellation?: OpenCodeCancellation;
  interruptedTurnId: TurnId | undefined;
  reconcileIdleStatus: boolean;
  awaitingBusyAfterInterruption: boolean;
  pendingIdleReconciliation: OpenCodeIdleReconciliation | undefined;
  promptGeneration: number;
  promptAdmission: OpenCodePromptAdmission | undefined;
  readonly promptSemaphore: Semaphore.Semaphore;

  readonly pendingPrompts: Map<Deferred.Deferred<never, ProviderAdapterRequestError>, TurnId>;

  session: ProviderSession;
  readonly client: OpencodeClient;
  readonly server: OpenCodeServerConnection;
  readonly directory: string;
  readonly openCodeSessionId: string;
  readonly relatedSessionIds: Set<string>;
  readonly pendingPermissions: Map<string, PermissionRequest>;
  readonly pendingQuestions: Map<string, QuestionRequest>;
  readonly messageRoleById: Map<string, "user" | "assistant">;
  readonly partById: Map<string, Part>;
  readonly emittedTextByPartId: Map<string, string>;
  readonly completedAssistantPartIds: Set<string>;
  readonly turns: Array<OpenCodeTurnSnapshot>;
  activeTurnId: TurnId | undefined;
  activeAgent: string | undefined;
  activeVariant: string | undefined;
  /**
   * One-shot guard flipped by `stopOpenCodeContext` / `emitUnexpectedExit`.
   * The session lifecycle is owned by `sessionScope`; this Ref exists only
   * so concurrent callers can race the transition safely via `getAndSet`.
   */
  readonly stopped: Ref.Ref<boolean>;
  /**
   * Sole lifecycle handle for the session. Closing this scope:
   *   - aborts the `AbortController` registered as a finalizer
   *     (cancels the in-flight `event.subscribe` fetch),
   *   - interrupts the event-pump and server-exit fibers forked
   *     via `Effect.forkIn(sessionScope)`,
   *   - tears down the OpenCode server process for scope-owned servers.
   */
  readonly sessionScope: Scope.Closeable;
}

export interface OpenCodeAdapterLiveOptions {
  readonly instanceId?: ProviderInstanceId;
  readonly environment?: NodeJS.ProcessEnv;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/**
 * Map a tagged OpenCodeRuntimeError produced by {@link runOpenCodeSdk} into
 * the adapter-boundary `ProviderAdapterRequestError`. SDK-method-level call
 * sites pipe through this in `Effect.mapError` so they never build the error
 * shape by hand.
 */
const toRequestError = (cause: OpenCodeRuntimeError): ProviderAdapterRequestError =>
  new ProviderAdapterRequestError({
    provider: PROVIDER,
    method: cause.operation,
    detail: cause.detail,
    cause: cause.cause,
  });

/**
 * Map a `Cause.squash`-ed failure into a `ProviderAdapterProcessError`. The
 * typed cause is usually an `OpenCodeRuntimeError` (from {@link runOpenCodeSdk}),
 * in which case we preserve its `detail`; otherwise we fall back to
 * {@link openCodeRuntimeErrorDetail} for unknown causes (defects, etc.).
 */
const toProcessError = (threadId: ThreadId, cause: unknown): ProviderAdapterProcessError =>
  new ProviderAdapterProcessError({
    provider: PROVIDER,
    threadId,
    detail: OpenCodeRuntimeError.is(cause) ? cause.detail : openCodeRuntimeErrorDetail(cause),
    cause,
  });

type EventBaseInput = {
  readonly threadId: ThreadId;
  readonly turnId?: TurnId | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly raw?: unknown;
};

function toToolLifecycleItemType(toolName: string): ToolLifecycleItemType {
  const normalized = toolName.toLowerCase();
  if (normalized.includes("bash") || normalized.includes("command")) {
    return "command_execution";
  }
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch") ||
    normalized.includes("multiedit")
  ) {
    return "file_change";
  }
  if (normalized.includes("web")) {
    return "web_search";
  }
  if (normalized.includes("mcp")) {
    return "mcp_tool_call";
  }
  if (normalized.includes("image")) {
    return "image_view";
  }
  if (
    normalized.includes("task") ||
    normalized.includes("agent") ||
    normalized.includes("subtask")
  ) {
    return "collab_agent_tool_call";
  }
  return "dynamic_tool_call";
}

export function mapPermissionToRequestType(
  permission: string,
):
  | "command_execution_approval"
  | "file_read_approval"
  | "file_change_approval"
  | "dynamic_tool_call" {
  switch (permission) {
    case "bash":
      return "command_execution_approval";
    case "read":
      return "file_read_approval";
    case "edit":
      return "file_change_approval";
    default:
      return "dynamic_tool_call";
  }
}

function mapPermissionDecision(reply: "once" | "always" | "reject"): string {
  switch (reply) {
    case "once":
      return "accept";
    case "always":
      return "acceptForSession";
    case "reject":
    default:
      return "decline";
  }
}

function resolveTurnSnapshot(
  context: OpenCodeSessionContext,
  turnId: TurnId,
): OpenCodeTurnSnapshot {
  const existing = context.turns.find((turn) => turn.id === turnId);
  if (existing) {
    return existing;
  }

  const created: OpenCodeTurnSnapshot = { id: turnId, items: [] };
  context.turns.push(created);
  return created;
}

function appendTurnItem(
  context: OpenCodeSessionContext,
  turnId: TurnId | undefined,
  item: unknown,
): void {
  if (!turnId) {
    return;
  }
  resolveTurnSnapshot(context, turnId).items.push(item);
}

const ensureSessionContext = Effect.fn("ensureSessionContext")(function* (
  sessions: ReadonlyMap<ThreadId, OpenCodeSessionContext>,
  threadId: ThreadId,
) {
  const session = sessions.get(threadId);
  if (!session) {
    return yield* new ProviderAdapterSessionNotFoundError({
      provider: PROVIDER,
      threadId,
    });
  }
  if (yield* Ref.get(session.stopped)) {
    return yield* new ProviderAdapterSessionClosedError({
      provider: PROVIDER,
      threadId,
    });
  }
  return session;
});

function normalizeQuestionRequest(request: QuestionRequest): ReadonlyArray<UserInputQuestion> {
  return request.questions.map((question, index) => ({
    id: openCodeQuestionId(index, question),
    header: question.header,
    question: question.question,
    options: question.options.map((option) => ({
      label: option.label,
      description: option.description,
    })),
    ...(question.multiple ? { multiSelect: true } : {}),
  }));
}

function resolveTextStreamKind(part: Part | undefined): "assistant_text" | "reasoning_text" {
  return part?.type === "reasoning" ? "reasoning_text" : "assistant_text";
}

function textFromPart(part: Part): string | undefined {
  switch (part.type) {
    case "text":
    case "reasoning":
      return part.text;
    default:
      return undefined;
  }
}

function commonPrefixLength(left: string, right: string): number {
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) {
    index += 1;
  }
  return index;
}

function resolveLatestAssistantText(previousText: string | undefined, nextText: string): string {
  if (previousText && previousText.length > nextText.length && previousText.startsWith(nextText)) {
    return previousText;
  }
  return nextText;
}

export function mergeOpenCodeAssistantText(
  previousText: string | undefined,
  nextText: string,
): {
  readonly latestText: string;
  readonly deltaToEmit: string;
} {
  const latestText = resolveLatestAssistantText(previousText, nextText);
  const previous = previousText ?? "";
  const prefixLength = latestText.startsWith(previous)
    ? previous.length
    : commonPrefixLength(previous, latestText);
  return {
    latestText,
    deltaToEmit: latestText.slice(prefixLength),
  };
}

export function appendOpenCodeAssistantTextDelta(
  previousText: string,
  delta: string,
): {
  readonly nextText: string;
  readonly deltaToEmit: string;
} {
  return {
    nextText: previousText + delta,
    deltaToEmit: delta,
  };
}

const isoFromEpochMs = (value: number) =>
  DateTime.make(value).pipe(
    Option.match({
      onNone: () => undefined,
      onSome: DateTime.formatIso,
    }),
  );

function messageRoleForPart(
  context: OpenCodeSessionContext,
  part: Pick<Part, "messageID" | "type">,
): "assistant" | "user" | undefined {
  const known = context.messageRoleById.get(part.messageID);
  if (known) {
    return known;
  }
  return part.type === "tool" ? "assistant" : undefined;
}

function detailFromToolPart(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "completed":
      return part.state.output;
    case "error":
      return part.state.error;
    case "running":
      return part.state.title;
    default:
      return undefined;
  }
}

function toolStateCreatedAt(part: Extract<Part, { type: "tool" }>): string | undefined {
  switch (part.state.status) {
    case "running":
      return isoFromEpochMs(part.state.time.start);
    case "completed":
    case "error":
      return isoFromEpochMs(part.state.time.end);
    default:
      return undefined;
  }
}

function sessionErrorMessage(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "OpenCode session failed.";
  }
  const data = "data" in error && error.data && typeof error.data === "object" ? error.data : null;
  const message = data && "message" in data ? data.message : null;
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "OpenCode session failed.";
}

function updateProviderSession(
  context: OpenCodeSessionContext,
  patch: Partial<ProviderSession>,
  options?: {
    readonly clearActiveTurnId?: boolean;
    readonly clearLastError?: boolean;
  },
): Effect.Effect<ProviderSession> {
  return Effect.gen(function* () {
    return applyProviderSessionUpdate(context, patch, options, yield* nowIso);
  });
}

function applyProviderSessionUpdate(
  context: OpenCodeSessionContext,
  patch: Partial<ProviderSession>,
  options:
    | {
        readonly clearActiveTurnId?: boolean;
        readonly clearLastError?: boolean;
      }
    | undefined,
  updatedAt: string,
): ProviderSession {
  const nextSession = {
    ...context.session,
    ...patch,
    updatedAt,
  } as ProviderSession & Record<string, unknown>;
  const mutableSession = nextSession as Record<string, unknown>;
  if (options?.clearActiveTurnId) {
    delete mutableSession.activeTurnId;
  }
  if (options?.clearLastError) {
    delete mutableSession.lastError;
  }
  context.session = nextSession;
  return nextSession;
}

function cancelSubmissions(context: OpenCodeSessionContext, turnId?: TurnId) {
  for (const [pending, owner] of context.pendingPrompts) {
    if (turnId !== undefined && owner !== turnId) continue;
    Deferred.doneUnsafe(
      pending,
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "session.promptAsync",
          detail: "OpenCode stopped before acknowledging the prompt.",
        }),
      ),
    );
  }
}
function releaseSessionWaiters(context: OpenCodeSessionContext) {
  Deferred.doneUnsafe(
    context.firstConnection,
    Effect.fail(
      new ProviderAdapterRequestError({
        provider: PROVIDER,
        method: "event.subscribe",
        detail: "OpenCode session closed before the event stream connected.",
      }),
    ),
  );
  cancelSubmissions(context);
  if (context.cancellation) {
    Deferred.doneUnsafe(
      context.cancellation.completion,
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "session.abort",
          detail: "OpenCode session closed before confirming the stop.",
        }),
      ),
    );
    delete context.cancellation;
  }
}

// Discover children after stopping each parent, including sessions that
// started before the event subscription. Work one level at a time so a deep
// tree cannot multiply the request limit or overflow the call stack.
const abortOpenCodeDescendants = Effect.fn("abortOpenCodeDescendants")(function* (
  client: OpencodeClient,
  rootId: string,
) {
  const visited = new Set([rootId]);
  let frontier = [rootId];
  let failure: OpenCodeRuntimeError | undefined;
  const recordFailure = (error: OpenCodeRuntimeError) => {
    if (!isOpenCodeNotFound(error)) failure ??= error;
    return Effect.void;
  };
  while (frontier.length) {
    const next: string[] = [];
    yield* Effect.forEach(
      frontier,
      (id) =>
        Effect.gen(function* () {
          if (id !== rootId) {
            yield* runOpenCodeSdk("session.abort", (signal) =>
              client.session.abort({ sessionID: id }, { signal }),
            ).pipe(Effect.catch(recordFailure));
          }
          const result = yield* runOpenCodeSdk("session.children", (signal) =>
            client.session.children({ sessionID: id }, { signal }),
          ).pipe(Effect.catch(recordFailure));
          for (const child of result?.data ?? []) {
            if ((child.parentID && child.parentID !== id) || visited.has(child.id)) continue;
            visited.add(child.id);
            next.push(child.id);
          }
        }),
      { concurrency: 8, discard: true },
    );
    frontier = next;
  }
  if (failure) return yield* failure;
});

// Scope shutdown must finish even when an external OpenCode server has
// disappeared. Interrupt the HTTP request itself when its grace period ends.
const abortForTeardown = (client: OpencodeClient, sessionID: string) =>
  runOpenCodeSdk("session.abort", (signal) => client.session.abort({ sessionID }, { signal })).pipe(
    Effect.timeout("1 second"),
    Effect.ignore({ log: true }),
    Effect.andThen(
      abortOpenCodeDescendants(client, sessionID).pipe(
        Effect.timeout("1 second"),
        Effect.ignore({ log: true }),
      ),
    ),
  );

const stopOpenCodeContext = Effect.fn("stopOpenCodeContext")(function* (
  context: OpenCodeSessionContext,
  abortRemote = true,
) {
  // Race-safe one-shot: first caller flips the flag, everyone else no-ops.
  if (yield* Ref.getAndSet(context.stopped, true)) {
    return false;
  }

  releaseSessionWaiters(context);
  // Best-effort remote abort. The scope close below tears down the local
  // handles (event-pump fiber, server-exit fiber, event-subscribe fetch),
  // but we still want to tell OpenCode that this session is done.
  if (abortRemote) yield* abortForTeardown(context.client, context.openCodeSessionId);

  // Closing the session scope interrupts every fiber forked into it and
  // runs each finalizer we registered — the `AbortController.abort()` call,
  // the child-process termination, etc.
  yield* Scope.close(context.sessionScope, Exit.void);
  return true;
});

export function makeOpenCodeAdapter(
  openCodeSettings: OpenCodeSettings,
  options?: OpenCodeAdapterLiveOptions,
) {
  return Effect.gen(function* () {
    const boundInstanceId = options?.instanceId ?? ProviderInstanceId.make("opencode");
    const serverConfig = yield* ServerConfig;
    const openCodeRuntime = yield* OpenCodeRuntime;
    const crypto = yield* Crypto.Crypto;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sameDirectory = (left: string, right: string) =>
      isSameOpenCodeDirectory(fileSystem, path, left, right);
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
            stream: "native",
          })
        : undefined);
    // Only close loggers we created. If the caller passed one in via
    // `options.nativeEventLogger`, they own its lifecycle.
    const managedNativeEventLogger =
      options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;
    const runtimeEvents = yield* Queue.unbounded<ProviderRuntimeEvent>();
    const sessions = new Map<ThreadId, OpenCodeSessionContext>();
    function deleteContextIfCurrent(context: OpenCodeSessionContext) {
      if (sessions.get(context.session.threadId) === context)
        sessions.delete(context.session.threadId);
    }
    const awaitReady = Effect.fn("OpenCode.awaitReady")(function* (
      context: OpenCodeSessionContext,
    ) {
      yield* Deferred.await(context.firstConnection);
      const threadId = context.session.threadId;
      const current = yield* ensureSessionContext(sessions, threadId);
      if (current !== context)
        return yield* new ProviderAdapterSessionClosedError({ provider: PROVIDER, threadId });
      return context.session;
    });
    const randomUUIDv4 = crypto.randomUUIDv4.pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "crypto/randomUUIDv4",
            detail: "Failed to generate OpenCode runtime identifier.",
            cause,
          }),
      ),
    );
    let messageIdEpochMillis = -1;
    let messageIdCounter = 0;
    // Not Codex supplies the message ID to match prompt admission events. Keep OpenCode's sortable native shape so equal-time messages retain their upstream order.
    const makeOpenCodeMessageId = Effect.fn("makeOpenCodeMessageId")(function* () {
      const epochMillis = DateTime.toEpochMillis(yield* DateTime.now);
      if (epochMillis !== messageIdEpochMillis) {
        messageIdEpochMillis = epochMillis;
        messageIdCounter = 0;
      }
      messageIdCounter += 1;
      const encodedTime = BigInt.asUintN(
        48,
        BigInt(epochMillis) * 0x1000n + BigInt(messageIdCounter),
      )
        .toString(16)
        .padStart(12, "0");
      const randomBytes = yield* crypto.randomBytes(14).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "crypto/randomBytes",
              detail: "Failed to generate an OpenCode message identifier.",
              cause,
            }),
        ),
      );
      const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
      const random = Array.from(randomBytes, (byte) => alphabet[byte % alphabet.length]).join("");
      return `msg_${encodedTime}${random}`;
    });
    const buildEventBase = (input: EventBaseInput) =>
      Effect.all({
        eventId: randomUUIDv4.pipe(Effect.map(EventId.make)),
        createdAt: input.createdAt === undefined ? nowIso : Effect.succeed(input.createdAt),
      }).pipe(
        Effect.map(({ eventId, createdAt }) => ({
          eventId,
          provider: PROVIDER,
          threadId: input.threadId,
          createdAt,
          ...(input.turnId ? { turnId: input.turnId } : {}),
          ...(input.itemId ? { itemId: RuntimeItemId.make(input.itemId) } : {}),
          ...(input.requestId ? { requestId: RuntimeRequestId.make(input.requestId) } : {}),
          ...(input.raw !== undefined
            ? {
                raw: {
                  source: "opencode.sdk.event" as const,
                  payload: input.raw,
                },
              }
            : {}),
        })),
      );

    // Layer-level finalizer: when the adapter layer shuts down, stop every
    // session. Each session's `Scope.close` tears down its spawned OpenCode
    // server (via the `ChildProcessSpawner` finalizer installed in
    // `startOpenCodeServerProcess`) and interrupts the forked event/exit
    // fibers. Consumers that can't reason about Effect scopes therefore
    // cannot leak OpenCode child processes by forgetting to call `stopAll`.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const contexts = [...sessions.values()];
        sessions.clear();
        // `ignoreCause` swallows both typed failures (none here) and defects
        // from throwing scope finalizers so a sibling's death can't interrupt
        // the remaining cleanups.
        yield* Effect.forEach(
          contexts,
          (context) => Effect.ignoreCause(stopOpenCodeContext(context)),
          { concurrency: "unbounded", discard: true },
        );
        // Close the logger AFTER session teardown so any final lifecycle
        // events emitted during shutdown still get written. `close` flushes
        // the `Logger.batched` window and closes each per-thread
        // `RotatingFileSink` handle owned by the logger's internal scope.
        if (managedNativeEventLogger !== undefined) {
          yield* managedNativeEventLogger.close();
        }
      }).pipe(Effect.ensuring(Queue.shutdown(runtimeEvents))),
    );

    const emit = (event: ProviderRuntimeEvent) =>
      Queue.offer(runtimeEvents, event).pipe(Effect.asVoid);
    const writeNativeEvent = (
      threadId: ThreadId,
      event: {
        readonly observedAt: string;
        readonly event: Record<string, unknown>;
      },
    ) => (nativeEventLogger ? nativeEventLogger.write(event, threadId) : Effect.void);
    const writeNativeEventBestEffort = (
      threadId: ThreadId,
      event: {
        readonly observedAt: string;
        readonly event: Record<string, unknown>;
      },
    ) => writeNativeEvent(threadId, event).pipe(Effect.catchCause(() => Effect.void));

    const emitUnexpectedExit = Effect.fn("emitUnexpectedExit")(function* (
      context: OpenCodeSessionContext,
      message: string,
    ) {
      // Atomic one-shot: two fibers can race here (the event-pump on stream
      // failure and the server-exit watcher). `getAndSet` flips the flag in
      // a single step so the loser observes `true` and returns; a plain
      // `Ref.get` would let both racers slip past and emit duplicates.
      if (yield* Ref.getAndSet(context.stopped, true)) {
        return;
      }
      releaseSessionWaiters(context);
      const turnId = context.activeTurnId;
      deleteContextIfCurrent(context);
      // Emit lifecycle events BEFORE tearing down the scope. Both call sites
      // run this inside a fiber forked via `Effect.forkIn(context.sessionScope)`;
      // closing that scope triggers the fiber-interrupt finalizer, so any
      // subsequent yield point would unwind and silently drop these emits.
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId,
        })),
        type: "runtime.error",
        payload: {
          message,
          class: "transport_error",
        },
      }).pipe(Effect.ignore);
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId,
        })),
        type: "session.exited",
        payload: {
          reason: message,
          recoverable: false,
          exitKind: "error",
        },
      }).pipe(Effect.ignore);
      // Inline the teardown that `stopOpenCodeContext` would do; we can't
      // delegate to it because our `getAndSet` above already flipped the
      // one-shot guard, so the call would no-op.
      yield* abortForTeardown(context.client, context.openCodeSessionId);
      yield* Scope.close(context.sessionScope, Exit.void);
    });

    /** Emit content.delta and item.completed events for an assistant text part. */
    const emitAssistantTextDelta = Effect.fn("emitAssistantTextDelta")(function* (
      context: OpenCodeSessionContext,
      part: Part,
      turnId: TurnId | undefined,
      raw: unknown,
    ) {
      const text = textFromPart(part);
      if (text === undefined) {
        return;
      }
      const previousText = context.emittedTextByPartId.get(part.id);
      const { latestText, deltaToEmit } = mergeOpenCodeAssistantText(previousText, text);
      context.emittedTextByPartId.set(part.id, latestText);
      if (latestText !== text) {
        context.partById.set(
          part.id,
          (part.type === "text" || part.type === "reasoning"
            ? { ...part, text: latestText }
            : part) satisfies Part,
        );
      }
      if (deltaToEmit.length > 0) {
        yield* emit({
          ...(yield* buildEventBase({
            threadId: context.session.threadId,
            turnId,
            itemId: part.id,
            createdAt:
              (part.type === "text" || part.type === "reasoning") && part.time !== undefined
                ? isoFromEpochMs(part.time.start)
                : undefined,
            raw,
          })),
          type: "content.delta",
          payload: {
            streamKind: resolveTextStreamKind(part),
            delta: deltaToEmit,
          },
        });
      }

      if (
        part.type === "text" &&
        part.time?.end !== undefined &&
        !context.completedAssistantPartIds.has(part.id)
      ) {
        context.completedAssistantPartIds.add(part.id);
        yield* emit({
          ...(yield* buildEventBase({
            threadId: context.session.threadId,
            turnId,
            itemId: part.id,
            createdAt: isoFromEpochMs(part.time.end),
            raw,
          })),
          type: "item.completed",
          payload: {
            itemType: "assistant_message",
            status: "completed",
            title: "Assistant message",
            ...(latestText.length > 0 ? { detail: latestText } : {}),
          },
        });
      }
    });

    const cancelIdleReconciliation = Effect.fn("cancelIdleReconciliation")(function* (
      context: OpenCodeSessionContext,
    ) {
      const pending = context.pendingIdleReconciliation;
      context.pendingIdleReconciliation = undefined;
      if (pending?.fiber) {
        yield* Fiber.interrupt(pending.fiber);
      }
    });

    const completeOpenCodeTurn = Effect.fn("completeOpenCodeTurn")(function* (
      context: OpenCodeSessionContext,
      turnId: TurnId,
      promptGeneration: number,
      raw: unknown,
    ) {
      const updatedAt = yield* nowIso;
      const stopped = yield* Ref.get(context.stopped);
      if (
        stopped ||
        context.activeTurnId !== turnId ||
        context.promptGeneration !== promptGeneration ||
        context.cancellation?.turnId === turnId
      ) {
        return;
      }
      const pendingIdleReconciliation = context.pendingIdleReconciliation;
      if (
        pendingIdleReconciliation?.turnId === turnId &&
        pendingIdleReconciliation.promptGeneration === promptGeneration
      ) {
        context.pendingIdleReconciliation = undefined;
      }
      context.activeTurnId = undefined;
      context.activeAgent = undefined;
      context.activeVariant = undefined;
      context.interruptedTurnId = undefined;
      context.awaitingBusyAfterInterruption = false;
      context.reconcileIdleStatus = false;
      applyProviderSessionUpdate(
        context,
        { status: "ready" },
        { clearActiveTurnId: true },
        updatedAt,
      );
      if (pendingIdleReconciliation?.fiber) {
        yield* Fiber.interrupt(pendingIdleReconciliation.fiber);
      }
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId,
          raw,
        })),
        type: "turn.completed",
        payload: {
          state: "completed",
        },
      });
    });

    const scheduleIdleReconciliation = Effect.fn("scheduleIdleReconciliation")(function* (
      context: OpenCodeSessionContext,
      turnId: TurnId,
      raw: unknown,
    ) {
      const existing = context.pendingIdleReconciliation;
      if (existing?.turnId === turnId && existing.promptGeneration === context.promptGeneration) {
        existing.raw = raw;
        existing.dirty = true;
        return;
      }
      yield* cancelIdleReconciliation(context);

      const pending: OpenCodeIdleReconciliation = {
        turnId,
        promptGeneration: context.promptGeneration,
        raw,
        warned: false,
        dirty: false,
      };
      context.pendingIdleReconciliation = pending;
      const reconcile = Effect.gen(function* () {
        let retryCount = 0;
        while (context.pendingIdleReconciliation === pending) {
          if (
            context.activeTurnId !== turnId ||
            context.awaitingBusyAfterInterruption ||
            context.promptGeneration !== pending.promptGeneration
          ) {
            context.pendingIdleReconciliation = undefined;
            return;
          }
          const result = yield* runOpenCodeSdk("session.status", (signal) =>
            context.client.session.status(undefined, { signal }),
          ).pipe(
            Effect.timeout("1 second"),
            Effect.retry({ times: 1 }),
            Effect.match({
              onFailure: (cause) => ({ type: "unknown" as const, cause }),
              onSuccess: (response) => {
                const data = Option.getOrUndefined(decodeOpenCodeSessionStatusMap(response.data));
                if (data === undefined) {
                  return { type: "unknown" as const, cause: undefined };
                }
                const status = data[context.openCodeSessionId];
                if (status === undefined || status.type === "idle") {
                  return { type: "idle" as const };
                }
                if (status.type === "busy" || status.type === "retry") {
                  return { type: "busy" as const };
                }
                return { type: "unknown" as const, cause: undefined };
              },
            }),
          );

          if (
            context.pendingIdleReconciliation !== pending ||
            context.activeTurnId !== turnId ||
            context.promptGeneration !== pending.promptGeneration
          ) {
            return;
          }
          if (result.type === "idle") {
            context.pendingIdleReconciliation = undefined;
            yield* completeOpenCodeTurn(context, turnId, pending.promptGeneration, pending.raw);
            return;
          }
          if (result.type === "busy") {
            if (pending.dirty) {
              pending.dirty = false;
              continue;
            }
            context.pendingIdleReconciliation = undefined;
            return;
          }
          if (!pending.warned) {
            pending.warned = true;
            yield* emit({
              ...(yield* buildEventBase({ threadId: context.session.threadId, turnId })),
              type: "runtime.warning",
              payload: {
                message: "OpenCode turn completion is waiting for session status.",
                detail:
                  result.cause === undefined
                    ? "session.status returned missing or invalid status data."
                    : openCodeRuntimeErrorDetail(result.cause),
              },
            });
          }
          const delayMs = Math.min(250 * 2 ** retryCount, 5_000);
          retryCount += 1;
          yield* Effect.sleep(`${delayMs} millis`);
        }
      }).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.ensuring(
          Effect.sync(() => {
            if (context.pendingIdleReconciliation === pending) {
              context.pendingIdleReconciliation = undefined;
            }
          }),
        ),
      );
      pending.fiber = yield* reconcile.pipe(Effect.forkIn(context.sessionScope));
    });

    const failPromptAdmissionRecovery = Effect.fn("failPromptAdmissionRecovery")(function* (
      context: OpenCodeSessionContext,
      promptAdmission: OpenCodePromptAdmission,
    ) {
      if (
        context.promptAdmission !== promptAdmission ||
        context.activeTurnId !== promptAdmission.turnId ||
        context.promptGeneration !== promptAdmission.generation ||
        context.cancellation ||
        sessions.get(context.session.threadId) !== context ||
        (yield* Ref.get(context.stopped))
      ) {
        return;
      }
      const detail =
        "OpenCode accepted the prompt, but Not Codex could not confirm its message or session status.";
      // No echo or late status can turn this expired admission into a success.
      promptAdmission.cancelled = true;
      const cleanup: OpenCodeCancellation = {
        rootStopped: Deferred.makeUnsafe<void>(),
        turnId: promptAdmission.turnId,
        completion: Deferred.makeUnsafe<void, ProviderAdapterRequestError>(),
      };
      context.cancellation = cleanup;
      const abortExit = yield* Effect.exit(
        Effect.raceFirst(
          runOpenCodeSdk("session.abort", (signal) =>
            context.client.session.abort({ sessionID: context.openCodeSessionId }, { signal }),
          ),
          Deferred.await(cleanup.rootStopped),
        ).pipe(
          Effect.andThen(abortOpenCodeDescendants(context.client, context.openCodeSessionId)),
          Effect.timeout("1 second"),
        ),
      );
      if (context.cancellation !== cleanup) return;
      if (Exit.isFailure(abortExit)) {
        yield* emitUnexpectedExit(
          context,
          `${detail} The cleanup abort also failed: ${openCodeRuntimeErrorDetail(Cause.squash(abortExit.cause))}`,
        );
        return;
      }
      delete context.cancellation;
      Deferred.doneUnsafe(cleanup.completion, Exit.void);
      if (
        context.promptAdmission !== promptAdmission ||
        context.activeTurnId !== promptAdmission.turnId
      )
        return;
      context.promptAdmission = undefined;
      context.activeTurnId = undefined;
      context.activeAgent = undefined;
      context.activeVariant = undefined;
      context.awaitingBusyAfterInterruption = false;
      context.interruptedTurnId = promptAdmission.turnId;
      context.reconcileIdleStatus = true;
      yield* updateProviderSession(
        context,
        { status: "error", lastError: detail },
        { clearActiveTurnId: true },
      );
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId: promptAdmission.turnId,
          raw: promptAdmission.recoveryRaw,
        })),
        type: "turn.completed",
        payload: {
          state: "failed",
          errorMessage: detail,
        },
      });
      yield* emit({
        ...(yield* buildEventBase({
          threadId: context.session.threadId,
          turnId: promptAdmission.turnId,
          raw: promptAdmission.recoveryRaw,
        })),
        type: "runtime.error",
        payload: {
          message: detail,
          class: "transport_error",
        },
      });
    });

    const schedulePromptAdmissionRecovery = Effect.fn("schedulePromptAdmissionRecovery")(function* (
      context: OpenCodeSessionContext,
      raw: unknown,
    ) {
      const promptAdmission = context.promptAdmission;
      if (!promptAdmission || promptAdmission.cancelled) {
        return;
      }
      if (raw !== undefined) {
        promptAdmission.recoveryRaw = raw;
      }
      if (promptAdmission.recoveryFiber) {
        return;
      }
      const recover = Effect.gen(function* () {
        yield* Deferred.await(promptAdmission.acceptance);
        for (let retryCount = 0; retryCount < 5; retryCount += 1) {
          if (
            context.promptAdmission !== promptAdmission ||
            context.activeTurnId !== promptAdmission.turnId ||
            context.promptGeneration !== promptAdmission.generation ||
            promptAdmission.cancelled ||
            (yield* Ref.get(context.stopped))
          ) {
            return;
          }

          if (!promptAdmission.messageObserved) {
            const response = yield* runOpenCodeSdk("session.message", (signal) =>
              context.client.session.message(
                {
                  sessionID: context.openCodeSessionId,
                  messageID: promptAdmission.messageId,
                },
                { signal },
              ),
            ).pipe(Effect.timeout("1 second"), Effect.option);
            const stopped = yield* Ref.get(context.stopped);
            if (
              stopped ||
              sessions.get(context.session.threadId) !== context ||
              context.promptAdmission !== promptAdmission ||
              context.activeTurnId !== promptAdmission.turnId ||
              context.promptGeneration !== promptAdmission.generation ||
              promptAdmission.cancelled
            ) {
              return;
            }
            const message = Option.isSome(response) ? response.value.data : undefined;
            if (message?.info.id === promptAdmission.messageId && message.info.role === "user") {
              promptAdmission.messageObserved = true;
              context.messageRoleById.set(promptAdmission.messageId, "user");
            }
          }

          const statusResponse = yield* runOpenCodeSdk("session.status", (signal) =>
            context.client.session.status(undefined, { signal }),
          ).pipe(Effect.timeout("1 second"), Effect.option);
          const stopped = yield* Ref.get(context.stopped);
          if (
            stopped ||
            sessions.get(context.session.threadId) !== context ||
            context.promptAdmission !== promptAdmission ||
            context.activeTurnId !== promptAdmission.turnId ||
            context.promptGeneration !== promptAdmission.generation ||
            promptAdmission.cancelled
          ) {
            return;
          }
          const statusData = Option.isSome(statusResponse)
            ? Option.getOrUndefined(decodeOpenCodeSessionStatusMap(statusResponse.value.data))
            : undefined;
          const status = statusData?.[context.openCodeSessionId];
          const isIdle =
            statusData !== undefined && (status === undefined || status.type === "idle");
          const isBusy = status?.type === "busy" || status?.type === "retry";
          if (isBusy) {
            promptAdmission.busyObserved = true;
            promptAdmission.idleStatusConfirmations = 0;
            context.awaitingBusyAfterInterruption = false;
            context.promptAdmission = undefined;
            return;
          }

          const idle = promptAdmission.idleDuringAdmission ?? promptAdmission.priorIdle;
          if (
            isIdle &&
            idle !== undefined &&
            (promptAdmission.messageObserved || promptAdmission.busyObserved)
          ) {
            context.promptAdmission = undefined;
            context.awaitingBusyAfterInterruption = false;
            yield* scheduleIdleReconciliation(context, promptAdmission.turnId, idle.raw);
            return;
          }
          if (isIdle && promptAdmission.messageObserved) {
            promptAdmission.idleStatusConfirmations += 1;
            if (promptAdmission.idleStatusConfirmations >= 2) {
              context.promptAdmission = undefined;
              context.awaitingBusyAfterInterruption = false;
              yield* completeOpenCodeTurn(
                context,
                promptAdmission.turnId,
                promptAdmission.generation,
                {
                  type: "session.status.recovered",
                  status: statusData,
                },
              );
              return;
            }
          } else if (!isIdle) {
            promptAdmission.idleStatusConfirmations = 0;
          }
          if (
            isIdle &&
            promptAdmission.messageObserved &&
            promptAdmission.recoveryRaw !== undefined
          ) {
            context.promptAdmission = undefined;
            context.awaitingBusyAfterInterruption = false;
            yield* scheduleIdleReconciliation(
              context,
              promptAdmission.turnId,
              promptAdmission.recoveryRaw,
            );
            return;
          }

          const delayMs = Math.min(250 * 2 ** retryCount, 2_000);
          yield* Effect.sleep(`${delayMs} millis`);
        }
        // A session abort also affects any follow-up that has already reached
        // OpenCode. Keep the admission check and cleanup inside the send lock.
        yield* context.promptSemaphore.withPermits(1)(
          failPromptAdmissionRecovery(context, promptAdmission),
        );
      }).pipe(
        Effect.catchCause(() => Effect.void),
        Effect.ensuring(
          Effect.sync(() => {
            delete promptAdmission.recoveryFiber;
          }),
        ),
      );
      promptAdmission.recoveryFiber = yield* recover.pipe(Effect.forkIn(context.sessionScope));
    });

    const confirmInterrupted = Effect.fn("OpenCode.confirmInterrupted")(function* (
      context: OpenCodeSessionContext,
      turnId: TurnId,
    ) {
      if (context.activeTurnId !== turnId || context.interruptedTurnId === turnId) return;
      context.interruptedTurnId = turnId;
      context.reconcileIdleStatus = true;
      context.awaitingBusyAfterInterruption = false;
      const admission = context.promptAdmission;
      context.promptAdmission = undefined;
      if (admission) {
        admission.cancelled = true;
        Deferred.doneUnsafe(admission.acceptance, Exit.void);
      }
      context.activeTurnId = undefined;
      cancelSubmissions(context, turnId);
      context.activeAgent = undefined;
      context.activeVariant = undefined;
      yield* updateProviderSession(
        context,
        { status: "ready" },
        { clearActiveTurnId: true, clearLastError: true },
      );
      yield* emit({
        ...(yield* buildEventBase({ threadId: context.session.threadId, turnId })),
        type: "turn.aborted",
        payload: { reason: "Interrupted by user.", interruptedByUser: true },
      });
    });

    const handleRelatedEvent = Effect.fn("handleRelatedEvent")(function* (
      context: OpenCodeSessionContext,
      event: OpenCodeSubscribedEvent,
    ) {
      const turnId = context.activeTurnId;
      const generation = context.promptGeneration;
      yield* writeNativeEventBestEffort(context.session.threadId, {
        observedAt: yield* nowIso,
        event: {
          provider: PROVIDER,
          threadId: context.session.threadId,
          providerThreadId: context.openCodeSessionId,
          type: event.type,
          ...(turnId ? { turnId } : {}),
          payload: event,
        },
      });

      // Native logging may yield while a newer prompt takes over.
      if (
        event.type === "session.status" &&
        (turnId !== context.activeTurnId || generation !== context.promptGeneration)
      )
        return;
      const suppressInterruptedParentOutput =
        ((context.activeTurnId === undefined &&
          (context.interruptedTurnId !== undefined || context.reconcileIdleStatus)) ||
          context.awaitingBusyAfterInterruption) &&
        (event.type === "message.part.delta" ||
          event.type === "message.part.updated" ||
          (event.type === "message.updated" && event.properties.info.role === "assistant"));
      if (suppressInterruptedParentOutput) {
        return;
      }

      switch (event.type) {
        case "session.updated": {
          const title = openCodeEventSessionTitle(event);
          if (title) {
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                raw: event,
              })),
              type: "thread.metadata.updated",
              payload: {
                name: title,
                metadata: {
                  sessionID: context.openCodeSessionId,
                },
              },
            });
          }
          break;
        }

        case "message.updated": {
          const promptAdmission = context.promptAdmission;
          if (
            event.properties.info.role === "user" &&
            promptAdmission?.messageId === event.properties.info.id &&
            !promptAdmission.cancelled
          ) {
            promptAdmission.messageObserved = true;
            if (promptAdmission.accepted) {
              const idle = promptAdmission.idleDuringAdmission;
              context.awaitingBusyAfterInterruption = false;
              context.promptAdmission = undefined;
              if (promptAdmission.recoveryFiber) {
                yield* Fiber.interrupt(promptAdmission.recoveryFiber);
              }
              if (idle) {
                yield* scheduleIdleReconciliation(context, idle.turnId, idle.raw);
              }
            }
          }
          context.messageRoleById.set(event.properties.info.id, event.properties.info.role);
          if (event.properties.info.role === "assistant") {
            for (const part of context.partById.values()) {
              if (part.messageID !== event.properties.info.id) {
                continue;
              }
              yield* emitAssistantTextDelta(context, part, turnId, event);
            }
          }
          break;
        }

        case "message.removed": {
          context.messageRoleById.delete(event.properties.messageID);
          break;
        }

        case "message.part.delta": {
          const existingPart = context.partById.get(event.properties.partID);
          if (!existingPart) {
            break;
          }
          const role = messageRoleForPart(context, existingPart);
          if (role !== "assistant") {
            break;
          }
          const streamKind = resolveTextStreamKind(existingPart);
          const delta = event.properties.delta;
          if (delta.length === 0) {
            break;
          }
          const previousText =
            context.emittedTextByPartId.get(event.properties.partID) ??
            textFromPart(existingPart) ??
            "";
          const { nextText, deltaToEmit } = appendOpenCodeAssistantTextDelta(previousText, delta);
          if (deltaToEmit.length === 0) {
            break;
          }
          context.emittedTextByPartId.set(event.properties.partID, nextText);
          if (existingPart.type === "text" || existingPart.type === "reasoning") {
            context.partById.set(event.properties.partID, {
              ...existingPart,
              text: nextText,
            });
          }
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              itemId: event.properties.partID,
              raw: event,
            })),
            type: "content.delta",
            payload: {
              streamKind,
              delta: deltaToEmit,
            },
          });
          break;
        }

        case "message.part.updated": {
          const part = event.properties.part;
          context.partById.set(part.id, part);
          const messageRole = messageRoleForPart(context, part);

          if (messageRole === "assistant") {
            yield* emitAssistantTextDelta(context, part, turnId, event);
          }

          if (part.type === "tool") {
            const itemType = toToolLifecycleItemType(part.tool);
            const title =
              part.state.status === "running" ? (part.state.title ?? part.tool) : part.tool;
            const detail = detailFromToolPart(part);
            const payload = {
              itemType,
              ...(part.state.status === "error"
                ? { status: "failed" as const }
                : part.state.status === "completed"
                  ? { status: "completed" as const }
                  : { status: "inProgress" as const }),
              ...(title ? { title } : {}),
              ...(detail ? { detail } : {}),
              data: {
                tool: part.tool,
                state: part.state,
              },
            };
            const runtimeEvent: ProviderRuntimeEvent = {
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId,
                itemId: part.callID,
                createdAt: toolStateCreatedAt(part),
                raw: event,
              })),
              type:
                part.state.status === "pending"
                  ? "item.started"
                  : part.state.status === "completed" || part.state.status === "error"
                    ? "item.completed"
                    : "item.updated",
              payload,
            };
            appendTurnItem(context, turnId, part);
            yield* emit(runtimeEvent);
          }
          break;
        }

        case "permission.asked": {
          context.pendingPermissions.set(event.properties.id, event.properties);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.id,
              raw: event,
            })),
            type: "request.opened",
            payload: {
              requestType: mapPermissionToRequestType(event.properties.permission),
              detail:
                event.properties.patterns.length > 0
                  ? event.properties.patterns.join("\n")
                  : event.properties.permission,
              args: event.properties.metadata,
            },
          });
          break;
        }

        case "permission.replied": {
          const pendingPermission = context.pendingPermissions.get(event.properties.requestID);
          context.pendingPermissions.delete(event.properties.requestID);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "request.resolved",
            payload: {
              requestType: mapPermissionToRequestType(pendingPermission?.permission ?? "unknown"),
              decision: mapPermissionDecision(event.properties.reply),
            },
          });
          break;
        }

        case "question.asked": {
          context.pendingQuestions.set(event.properties.id, event.properties);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.id,
              raw: event,
            })),
            type: "user-input.requested",
            payload: {
              questions: normalizeQuestionRequest(event.properties),
            },
          });
          break;
        }

        case "question.replied": {
          const request = context.pendingQuestions.get(event.properties.requestID);
          context.pendingQuestions.delete(event.properties.requestID);
          const answers = Object.fromEntries(
            (request?.questions ?? []).map((question, index) => [
              openCodeQuestionId(index, question),
              event.properties.answers[index]?.join(", ") ?? "",
            ]),
          );
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "user-input.resolved",
            payload: { answers },
          });
          break;
        }

        case "question.rejected": {
          context.pendingQuestions.delete(event.properties.requestID);
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              turnId,
              requestId: event.properties.requestID,
              raw: event,
            })),
            type: "user-input.resolved",
            payload: { answers: {} },
          });
          break;
        }

        case "session.status": {
          if (event.properties.status.type === "busy") {
            if (turnId === undefined) {
              break;
            }
            yield* cancelIdleReconciliation(context);
            context.awaitingBusyAfterInterruption = false;
            if (context.promptAdmission?.turnId === turnId) {
              context.promptAdmission.busyObserved = true;
              yield* schedulePromptAdmissionRecovery(context, event);
            }
            yield* updateProviderSession(context, {
              status: "running",
              activeTurnId: turnId,
            });
          }

          if (event.properties.status.type === "retry") {
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId,
                raw: event,
              })),
              type: "runtime.warning",
              payload: {
                message: event.properties.status.message,
                detail: event.properties.status,
              },
            });
            break;
          }

          if (event.properties.status.type === "idle" && turnId) {
            if (context.cancellation?.turnId === turnId) {
              context.cancellation.idle = event;
              break;
            }
            if (context.promptAdmission?.turnId === turnId) {
              context.promptAdmission.idleDuringAdmission = { turnId, raw: event };
              context.promptAdmission.idleObservedAfterMessage =
                context.promptAdmission.messageObserved;
              yield* schedulePromptAdmissionRecovery(context, event);
              break;
            }
            if (context.awaitingBusyAfterInterruption) {
              break;
            }
            if (context.reconcileIdleStatus) {
              yield* scheduleIdleReconciliation(context, turnId, event);
              break;
            }
            yield* completeOpenCodeTurn(context, turnId, context.promptGeneration, event);
          }
          break;
        }

        case "session.error": {
          const error = event.properties.error;
          if (error && error.name === "MessageAbortedError") {
            const cancellation = context.cancellation;
            if (cancellation && cancellation.turnId === turnId) {
              yield* Deferred.succeed(cancellation.rootStopped, undefined);
              break;
            }
            if (context.interruptedTurnId || context.reconcileIdleStatus) break;
            if (turnId) yield* confirmInterrupted(context, turnId);
            else context.reconcileIdleStatus = true;
            break;
          }
          // Claim the failed turn before waking a pending stop. Its HTTP
          // acknowledgement cannot supersede the provider's failure.
          const activeTurnId = context.activeTurnId;
          context.activeTurnId = undefined;
          context.activeAgent = undefined;
          context.activeVariant = undefined;
          context.promptAdmission = undefined;
          context.awaitingBusyAfterInterruption = false;
          context.reconcileIdleStatus = false;
          const message = sessionErrorMessage(event.properties.error);
          const cancellation = context.cancellation;
          // A terminal error settles only the parent. Other callers must
          // still wait for the child requests to finish.
          if (cancellation) yield* Deferred.succeed(cancellation.rootStopped, undefined);
          yield* cancelIdleReconciliation(context);
          yield* updateProviderSession(
            context,
            {
              status: "error",
              lastError: message,
            },
            { clearActiveTurnId: true },
          );
          if (activeTurnId) {
            yield* emit({
              ...(yield* buildEventBase({
                threadId: context.session.threadId,
                turnId: activeTurnId,
                raw: event,
              })),
              type: "turn.completed",
              payload: {
                state: "failed",
                errorMessage: message,
              },
            });
          }
          yield* emit({
            ...(yield* buildEventBase({
              threadId: context.session.threadId,
              raw: event,
            })),
            type: "runtime.error",
            payload: {
              message,
              class: "provider_error",
              detail: event.properties.error,
            },
          });
          break;
        }

        default:
          break;
      }
    });

    // A shared OpenCode server multiplexes all projects. Only forward
    // requests from verified descendants, never their text or lifecycle.
    const isRelatedSession = Effect.fn("OpenCode.isRelatedSession")(function* (
      context: OpenCodeSessionContext,
      candidate: string,
    ) {
      const seen = new Set<string>();
      let current: string | undefined = candidate;
      while (current && seen.size < 32) {
        if (context.relatedSessionIds.has(current)) {
          for (const id of seen) context.relatedSessionIds.add(id);
          return true;
        }
        if (seen.has(current)) return false;
        seen.add(current);
        const sessionID: string = current;
        const response = yield* runOpenCodeSdk("session.get", (signal) =>
          context.client.session.get({ sessionID }, { signal }),
        ).pipe(Effect.catchIf(isOpenCodeNotFound, () => Effect.succeed(undefined)));
        if (!response?.data || response.data.id !== sessionID) return false;
        current = response.data.parentID;
      }
      return false;
    });

    const startEventPump = Effect.fn("startEventPump")(function* (
      context: OpenCodeSessionContext,
      resumed: boolean,
    ) {
      const lookups = yield* Semaphore.make(4);
      const delivery = yield* Semaphore.make(1);
      const checking = new Set<string>();
      const requestKey = (sessionID: string, id: string) => JSON.stringify([sessionID, id]);
      // Replies may arrive before a snapshot or an ancestry query finishes.
      const resolved = new Set<string>();
      type RequestEvent = Extract<
        OpenCodeSubscribedEvent,
        { type: "permission.asked" | "question.asked" }
      >;
      const publish = (event: RequestEvent) =>
        delivery.withPermits(1)(
          Effect.gen(function* () {
            const { id, sessionID } = event.properties;
            if (
              !context.relatedSessionIds.has(sessionID) ||
              resolved.has(requestKey(sessionID, id)) ||
              context.pendingQuestions.has(id) ||
              context.pendingPermissions.has(id)
            )
              return;
            yield* handleRelatedEvent(context, event);
          }),
        );
      const routeRequest = Effect.fn("OpenCode.routeRequest")(function* (event: RequestEvent) {
        const { id, sessionID } = event.properties;
        if (resolved.has(requestKey(sessionID, id)) || checking.has(requestKey(sessionID, id)))
          return;
        if (context.relatedSessionIds.has(sessionID)) return yield* publish(event);
        checking.add(requestKey(sessionID, id));
        // Never block the parent event stream on an unrelated server request.
        yield* isRelatedSession(context, sessionID).pipe(
          Effect.timeout("5 seconds"),
          lookups.withPermits(1),
          Effect.retry({ times: 2, schedule: Schedule.spaced("250 millis") }),
          Effect.flatMap((related) => (related ? publish(event) : Effect.void)),
          Effect.catch(() => Effect.logWarning("OpenCode request ancestry lookup failed")),
          Effect.ensuring(Effect.sync(() => checking.delete(requestKey(sessionID, id)))),
          Effect.forkIn(context.sessionScope),
        );
      });
      const handleSubscribedEvent = Effect.fn("OpenCode.handleSubscribedEvent")(function* (
        event: OpenCodeSubscribedEvent,
      ) {
        if (event.type === "server.connected") {
          if (yield* Deferred.isDone(context.firstConnection)) {
            yield* scheduleRestore();
            yield* schedulePromptAdmissionRecovery(context, event);
            return;
          }
          const updatedAt = yield* nowIso;
          if (
            (yield* Ref.get(context.stopped)) ||
            sessions.get(context.session.threadId) !== context
          )
            return;
          context.session = { ...context.session, status: "ready", updatedAt };
          yield* Deferred.succeed(context.firstConnection, undefined);
          if (resumed) yield* scheduleRestore();
          return;
        }
        if (event.type === "session.created" || event.type === "session.updated") {
          const info = event.properties.info;
          if (info.parentID && context.relatedSessionIds.has(info.parentID))
            context.relatedSessionIds.add(info.id);
        } else if (event.type === "session.deleted") {
          context.relatedSessionIds.delete(event.properties.info.id);
        }
        if (event.type === "permission.asked" || event.type === "question.asked")
          return yield* routeRequest(event);
        if (
          event.type === "permission.replied" ||
          event.type === "question.replied" ||
          event.type === "question.rejected"
        ) {
          const { requestID, sessionID } = event.properties;
          return yield* delivery.withPermits(1)(
            Effect.gen(function* () {
              const pending =
                event.type === "permission.replied"
                  ? context.pendingPermissions.get(requestID)
                  : context.pendingQuestions.get(requestID);
              if (pending && pending.sessionID !== sessionID) return;
              if (
                !pending &&
                !checking.has(requestKey(sessionID, requestID)) &&
                !context.relatedSessionIds.has(sessionID) &&
                !restoring
              )
                return;
              if (resolved.has(requestKey(sessionID, requestID))) return;
              resolved.add(requestKey(sessionID, requestID));
              if (pending || sessionID === context.openCodeSessionId)
                yield* handleRelatedEvent(context, event);
            }),
          );
        }
        if (openCodeEventSessionId(event) === context.openCodeSessionId)
          yield* handleRelatedEvent(context, event);
      });
      let restoring = false;
      let restoreAgain = false;
      const restore = Effect.gen(function* () {
        const permissions = runOpenCodeSdk("permission.list", (signal) =>
          context.client.permission.list(undefined, { signal }),
        ).pipe(
          Effect.flatMap((response) =>
            Effect.forEach(
              response.data ?? [],
              (properties) =>
                routeRequest({ type: "permission.asked", id: properties.id, properties }),
              { discard: true },
            ),
          ),
        );
        const questions = runOpenCodeSdk("question.list", (signal) =>
          context.client.question.list(undefined, { signal }),
        ).pipe(
          Effect.flatMap((response) =>
            Effect.forEach(
              response.data ?? [],
              (properties) =>
                routeRequest({ type: "question.asked", id: properties.id, properties }),
              { discard: true },
            ),
          ),
        );
        yield* Effect.forEach(
          [permissions, questions],
          (load) =>
            load.pipe(
              Effect.timeout("5 seconds"),
              Effect.catch(() => Effect.logWarning("OpenCode pending request recovery failed")),
            ),
          { concurrency: 2, discard: true },
        );
      });
      // Snapshot requests after each reconnect. If the stream reconnects
      // during a read, the old snapshot may predate a newly opened request.
      const scheduleRestore = Effect.fn("OpenCode.scheduleRestore")(function* () {
        if (restoring) {
          restoreAgain = true;
          return;
        }
        restoring = true;
        yield* Effect.gen(function* () {
          do {
            yield* restore;
            if (!restoreAgain) break;
            restoreAgain = false;
          } while (true);
          restoring = false;
        }).pipe(Effect.forkIn(context.sessionScope));
      });

      // One AbortController per session scope. The finalizer fires when
      // the scope closes (explicit stop, unexpected exit, or layer
      // shutdown) and cancels the in-flight `event.subscribe` fetch so
      // the async iterable unwinds cleanly.
      const eventsAbortController = new AbortController();
      yield* Scope.addFinalizer(
        context.sessionScope,
        Effect.sync(() => eventsAbortController.abort()),
      );

      // Fibers forked into `context.sessionScope` are interrupted
      // automatically when the scope closes — no bookkeeping required.
      yield* Effect.flatMap(
        runOpenCodeSdk("event.subscribe", () =>
          context.client.event.subscribe(undefined, {
            signal: eventsAbortController.signal,
          }),
        ),
        (subscription) =>
          Effect.gen(function* () {
            yield* Stream.fromAsyncIterable(
              subscription.stream,
              (cause) =>
                new OpenCodeRuntimeError({
                  operation: "event.subscribe",
                  detail: openCodeRuntimeErrorDetail(cause),
                  cause,
                }),
            ).pipe(Stream.runForEach(handleSubscribedEvent));
          }),
      ).pipe(
        Effect.exit,
        Effect.flatMap((exit) =>
          Effect.gen(function* () {
            // Expected paths: caller aborted the fetch or the session
            // has already been marked stopped. Treat as a clean exit.
            if (eventsAbortController.signal.aborted || (yield* Ref.get(context.stopped))) {
              return;
            }
            if (Exit.isFailure(exit)) {
              yield* emitUnexpectedExit(
                context,
                openCodeRuntimeErrorDetail(Cause.squash(exit.cause)),
              );
            }
          }),
        ),
        Effect.forkIn(context.sessionScope),
      );

      if (!context.server.external && context.server.exitCode !== null) {
        yield* context.server.exitCode.pipe(
          Effect.flatMap((code) =>
            Effect.gen(function* () {
              if (yield* Ref.get(context.stopped)) {
                return;
              }
              yield* emitUnexpectedExit(context, `OpenCode server exited unexpectedly (${code}).`);
            }),
          ),
          Effect.forkIn(context.sessionScope),
        );
      }
    });

    const startSession: OpenCodeAdapterShape["startSession"] = Effect.fn("startSession")(
      function* (input) {
        const binaryPath = openCodeSettings.binaryPath;
        const serverUrl = openCodeSettings.serverUrl;
        const serverPassword = openCodeSettings.serverPassword;
        const directory = input.cwd ?? serverConfig.cwd;
        const resumeSessionId = parseOpenCodeResume(input.resumeCursor)?.sessionId;
        const existing = sessions.get(input.threadId);
        if (existing) {
          if (existing.session.status === "connecting" && !(yield* Ref.get(existing.stopped)))
            return yield* awaitReady(existing);
          yield* stopOpenCodeContext(existing);
          deleteContextIfCurrent(existing);
        }

        const started = yield* Effect.gen(function* () {
          const sessionScope = yield* Scope.make();
          const startedExit = yield* Effect.exit(
            Effect.gen(function* () {
              // The runtime binds the server's lifetime to the Scope.Scope
              // we provide below — closing `sessionScope` kills the child
              // process automatically. No manual `server.close()` needed.
              const server = yield* openCodeRuntime.connectToOpenCodeServer({
                binaryPath,
                directory,
                serverUrl,
                ...(serverPassword ? { serverPassword } : {}),
                ...(options?.environment ? { environment: options.environment } : {}),
              });
              yield* requireOpenCodeSessionApi(server.version);
              const client = openCodeRuntime.createOpenCodeSdkClient({
                baseUrl: server.url,
                directory,
                ...(server.serverPassword !== undefined
                  ? { serverPassword: server.serverPassword }
                  : {}),
              });
              const binding = McpProviderSession.readMcpProviderSession(input.threadId);
              const mcpSession =
                binding && !server.external
                  ? yield* McpProviderSession.prepareAgentTools(
                      binding,
                      directory,
                      options?.environment ?? process.env,
                    )
                  : undefined;
              if (mcpSession && !server.external) {
                for (const entry of openCodeMcpServers(mcpSession)) {
                  yield* runOpenCodeSdk("mcp.add", () => client.mcp.add(entry));
                }
              }
              const resolved = yield* Effect.gen(function* () {
                const adopted = resumeSessionId
                  ? yield* runOpenCodeSdk("session.get", () =>
                      client.session.get({ sessionID: resumeSessionId }),
                    ).pipe(
                      Effect.map((response) => response.data),
                      Effect.catchIf(
                        (cause) => isOpenCodeNotFound(cause),
                        () => Effect.void,
                      ),
                    )
                  : undefined;

                const reusable =
                  adopted &&
                  (!adopted.directory || (yield* sameDirectory(adopted.directory, directory)))
                    ? adopted
                    : undefined;

                // An ordinary send may create or fork a session. A manual
                // continuation may only reopen the exact interrupted session.
                if (
                  input.nativeResume &&
                  (input.freshWorkspace ||
                    !reusable ||
                    reusable.id !== input.nativeResume.nativeThreadId ||
                    resumeSessionId !== input.nativeResume.nativeThreadId)
                )
                  return yield* new OpenCodeRuntimeError({
                    operation: "session.get",
                    detail:
                      "The interrupted OpenCode session is no longer available in this workspace.",
                  });

                if (reusable) {
                  yield* runOpenCodeSdk("session.update", () =>
                    client.session.update({
                      sessionID: reusable.id,
                      permission: buildOpenCodePermissionRules(
                        input.runtimeMode,
                        mcpSession?.disabledSkills,
                      ),
                    }),
                  );
                  return { openCodeSession: reusable, created: false };
                }

                if (adopted) {
                  yield* Effect.logInfo(
                    `OpenCode session '${adopted.id}' was created under a different working directory; forking into '${directory}' to preserve conversation history.`,
                  );
                  const forkedResponse = yield* runOpenCodeSdk("session.fork", () =>
                    client.session.fork({ sessionID: adopted.id, directory }),
                  );
                  const forked = forkedResponse.data;
                  if (!forked) {
                    return yield* new OpenCodeRuntimeError({
                      operation: "session.fork",
                      detail: "OpenCode session.fork returned no session payload.",
                    });
                  }
                  yield* runOpenCodeSdk("session.update", () =>
                    client.session.update({
                      sessionID: forked.id,
                      permission: buildOpenCodePermissionRules(
                        input.runtimeMode,
                        mcpSession?.disabledSkills,
                      ),
                    }),
                  );
                  return { openCodeSession: forked, created: true };
                }

                if (resumeSessionId) {
                  yield* Effect.logWarning(
                    `OpenCode session '${resumeSessionId}' no longer exists; starting a fresh session.`,
                  );
                }
                const createdResponse = yield* runOpenCodeSdk("session.create", () =>
                  client.session.create({
                    permission: buildOpenCodePermissionRules(
                      input.runtimeMode,
                      mcpSession?.disabledSkills,
                    ),
                  }),
                );
                if (!createdResponse.data) {
                  return yield* new OpenCodeRuntimeError({
                    operation: "session.create",
                    detail: "OpenCode session.create returned no session payload.",
                  });
                }
                return { openCodeSession: createdResponse.data, created: true };
              });
              return {
                sessionScope,
                server,
                client,
                openCodeSession: resolved.openCodeSession,
                created: resolved.created,
              };
            }).pipe(Effect.provideService(Scope.Scope, sessionScope)),
          );
          if (Exit.isFailure(startedExit)) {
            yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore);
            return yield* toProcessError(input.threadId, Cause.squash(startedExit.cause));
          }
          return startedExit.value;
        });

        const createdAt = yield* nowIso;
        const session: ProviderSession = {
          provider: PROVIDER,
          providerInstanceId: boundInstanceId,
          status: "connecting",
          runtimeMode: input.runtimeMode,
          cwd: directory,
          ...(input.modelSelection ? { model: input.modelSelection.model } : {}),
          threadId: input.threadId,
          resumeCursor: {
            schemaVersion: OPENCODE_RESUME_VERSION,
            sessionId: started.openCodeSession.id,
          },
          createdAt,
          updatedAt: createdAt,
        };

        const context: OpenCodeSessionContext = {
          session,
          client: started.client,
          server: started.server,
          directory,
          openCodeSessionId: started.openCodeSession.id,
          relatedSessionIds: new Set([started.openCodeSession.id]),
          pendingPermissions: new Map(),
          interruptedTurnId: undefined,
          reconcileIdleStatus: false,
          awaitingBusyAfterInterruption: false,
          pendingIdleReconciliation: undefined,
          promptGeneration: 0,
          promptAdmission: undefined,
          promptSemaphore: Semaphore.makeUnsafe(1),
          pendingPrompts: new Map(),
          pendingQuestions: new Map(),
          partById: new Map(),
          emittedTextByPartId: new Map(),
          messageRoleById: new Map(),
          completedAssistantPartIds: new Set(),
          turns: [],
          activeTurnId: undefined,
          activeAgent: undefined,
          activeVariant: undefined,
          firstConnection: Deferred.makeUnsafe<void, ProviderAdapterRequestError>(),
          stopped: yield* Ref.make(false),
          sessionScope: started.sessionScope,
        };
        // Publish once, after all yielding setup. Concurrent starts share the
        // same connection. A losing resume must never abort the shared remote.
        const winner = sessions.get(input.threadId);
        if (winner) {
          yield* stopOpenCodeContext(context, started.created);
          return yield* awaitReady(winner);
        }
        sessions.set(input.threadId, context);
        const cleanup = stopOpenCodeContext(context, started.created).pipe(
          Effect.ensuring(Effect.sync(() => deleteContextIfCurrent(context))),
        );
        yield* Effect.gen(function* () {
          yield* startEventPump(context, !started.created);
          yield* Deferred.await(context.firstConnection).pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () =>
                Effect.fail(
                  new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "event.subscribe",
                    detail: "OpenCode event stream did not connect within 10 seconds.",
                  }),
                ),
            }),
          );
          yield* awaitReady(context);
        }).pipe(Effect.onError(() => cleanup));

        yield* emit({
          ...(yield* buildEventBase({ threadId: input.threadId })),
          type: "session.started",
          payload: {
            message: "OpenCode session started",
          },
        });
        yield* emit({
          ...(yield* buildEventBase({ threadId: input.threadId })),
          type: "thread.started",
          payload: {
            providerThreadId: started.openCodeSession.id,
          },
        });

        return context.session;
      },
    );

    const sendTurn: OpenCodeAdapterShape["sendTurn"] = Effect.fn("sendTurn")(
      function* (input, onPromptOffer) {
        const context = yield* ensureSessionContext(sessions, input.threadId);
        yield* awaitReady(context);
        return yield* context.promptSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const messageId = yield* makeOpenCodeMessageId();
            const freshTurnId = TurnId.make(`opencode-turn-${yield* randomUUIDv4}`);
            // Resolve the steering target only after the previous stop settles.
            if (context.cancellation) {
              yield* Deferred.await(context.cancellation.completion);
              if (yield* Ref.get(context.stopped))
                return yield* new ProviderAdapterSessionNotFoundError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                });
            }
            // A sendTurn while a turn is active is a steer: OpenCode queues the
            // prompt into the busy session and the work continues as one turn, so
            // the active turn id is reused instead of opening a new turn.
            const steeringTurnId = context.activeTurnId;
            const turnId = steeringTurnId ?? freshTurnId;
            const modelSelection =
              input.modelSelection ??
              (context.session.model
                ? { instanceId: boundInstanceId, model: context.session.model }
                : undefined);
            if (modelSelection !== undefined && modelSelection.instanceId !== boundInstanceId) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "sendTurn",
                issue: `OpenCode model selection is bound to instance '${modelSelection?.instanceId}', expected '${boundInstanceId}'.`,
              });
            }
            const parsedModel = parseOpenCodeModelSlug(modelSelection?.model);
            if (!parsedModel) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "sendTurn",
                issue: "OpenCode model selection must use the 'provider/model' format.",
              });
            }

            const text = input.input?.trim();
            // OpenCode ingests images, text, and PDFs natively; formats its model
            // paths reject ride only as the prompt's file path line.
            const fileParts = toOpenCodeFileParts({
              attachments: input.attachments,
              resolveAttachmentPath: (attachment) =>
                resolveAttachmentPath({
                  attachmentsDir: serverConfig.attachmentsDir,
                  attachment,
                }),
            });
            // OpenCode continues a stopped turn on an empty parts array.
            // Never steer a live turn or replay a prompt on this path.
            if (
              input.nativeResume &&
              (input.nativeResume.nativeThreadId !== context.openCodeSessionId ||
                context.activeTurnId ||
                context.cancellation ||
                input.steer ||
                input.input ||
                input.attachments?.length ||
                input.history?.length)
            ) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "sendTurn",
                issue: "OpenCode resume requires the same idle session and no new input.",
              });
            }
            if (!input.nativeResume && !text && fileParts.length === 0) {
              return yield* new ProviderAdapterValidationError({
                provider: PROVIDER,
                operation: "sendTurn",
                issue: "OpenCode turns require text input or at least one attachment.",
              });
            }

            const agent = getModelSelectionStringOptionValue(modelSelection, "agent");
            const variant = getModelSelectionStringOptionValue(modelSelection, "variant");

            if (sessions.get(input.threadId) !== context || (yield* Ref.get(context.stopped))) {
              return yield* new ProviderAdapterSessionNotFoundError({
                provider: PROVIDER,
                threadId: input.threadId,
              });
            }
            yield* onPromptOffer ?? Effect.void;
            const pendingIdleReconciliation = context.pendingIdleReconciliation;
            const priorAwaitingBusy = context.awaitingBusyAfterInterruption;
            const priorIdleCandidate = pendingIdleReconciliation
              ? {
                  turnId: pendingIdleReconciliation.turnId,
                  raw: pendingIdleReconciliation.raw,
                }
              : undefined;
            context.pendingIdleReconciliation = undefined;
            const promptGeneration = context.promptGeneration + 1;
            const promptAdmission: OpenCodePromptAdmission = {
              generation: promptGeneration,
              turnId,
              messageId,
              priorAwaitingBusy,
              priorIdle: priorIdleCandidate,
              idleDuringAdmission: undefined,
              idleObservedAfterMessage: false,
              messageObserved: false,
              busyObserved: false,
              idleStatusConfirmations: 0,
              accepted: false,
              cancelled: false,
              acceptance: Deferred.makeUnsafe<void>(),
              recoveryRaw: undefined,
            };
            context.promptGeneration = promptGeneration;
            context.promptAdmission = promptAdmission;

            context.activeTurnId = turnId;
            context.activeAgent = agent ?? (input.interactionMode === "plan" ? "plan" : undefined);
            context.activeVariant = variant;
            if (steeringTurnId === undefined) {
              context.awaitingBusyAfterInterruption = context.interruptedTurnId !== undefined;
            }
            if (pendingIdleReconciliation?.fiber) {
              yield* Fiber.interrupt(pendingIdleReconciliation.fiber);
            }
            yield* updateProviderSession(
              context,
              {
                status: "running",
                activeTurnId: turnId,
                model: modelSelection?.model ?? context.session.model,
              },
              { clearLastError: true },
            );

            if (steeringTurnId === undefined) {
              yield* emit({
                ...(yield* buildEventBase({ threadId: input.threadId, turnId })),
                type: "turn.started",
                payload: {
                  model: modelSelection?.model ?? context.session.model,
                  ...(variant ? { effort: variant } : {}),
                },
              });
            }

            const pending = Deferred.makeUnsafe<never, ProviderAdapterRequestError>();
            context.pendingPrompts.set(pending, turnId);
            const submission = runOpenCodeSdk("session.promptAsync", (signal) =>
              context.client.session.promptAsync(
                {
                  sessionID: context.openCodeSessionId,
                  messageID: messageId,
                  model: parsedModel,
                  ...(context.activeAgent ? { agent: context.activeAgent } : {}),
                  ...(context.activeVariant ? { variant: context.activeVariant } : {}),
                  parts: [...(text ? [{ type: "text" as const, text }] : []), ...fileParts],
                },
                { signal },
              ),
            ).pipe(Effect.mapError(toRequestError));
            yield* Effect.raceFirst(submission, Deferred.await(pending)).pipe(
              Effect.ensuring(Effect.sync(() => context.pendingPrompts.delete(pending))),
              Effect.tapError((requestError) =>
                Effect.gen(function* () {
                  promptAdmission.cancelled = true;
                  yield* Deferred.succeed(promptAdmission.acceptance, undefined);
                  if (
                    context.promptAdmission !== promptAdmission ||
                    context.activeTurnId !== turnId ||
                    sessions.get(input.threadId) !== context
                  )
                    return;
                  context.promptAdmission = undefined;
                  if (steeringTurnId !== undefined) {
                    context.awaitingBusyAfterInterruption = promptAdmission.priorAwaitingBusy;
                    const idle = promptAdmission.idleDuringAdmission ?? promptAdmission.priorIdle;
                    if (idle) yield* scheduleIdleReconciliation(context, idle.turnId, idle.raw);
                    return;
                  }
                  context.awaitingBusyAfterInterruption = false;
                  context.activeTurnId = undefined;
                  context.activeAgent = undefined;
                  context.activeVariant = undefined;
                  yield* updateProviderSession(
                    context,
                    {
                      status: "ready",
                      model: modelSelection?.model ?? context.session.model,
                      lastError: requestError.detail,
                    },
                    { clearActiveTurnId: true },
                  );
                  yield* emit({
                    ...(yield* buildEventBase({
                      threadId: input.threadId,
                      turnId,
                    })),
                    type: "turn.aborted",
                    payload: {
                      reason: requestError.detail,
                    },
                  });
                }),
              ),
            );

            promptAdmission.accepted = true;
            yield* Deferred.succeed(promptAdmission.acceptance, undefined).pipe(Effect.ignore);
            if (
              context.promptAdmission === promptAdmission &&
              context.activeTurnId === turnId &&
              context.promptGeneration === promptAdmission.generation &&
              promptAdmission.messageObserved
            ) {
              context.awaitingBusyAfterInterruption = false;
              const idle = promptAdmission.idleDuringAdmission;
              if (idle && !promptAdmission.idleObservedAfterMessage) {
                yield* schedulePromptAdmissionRecovery(context, idle.raw);
              } else {
                context.promptAdmission = undefined;
              }
              if (idle && promptAdmission.idleObservedAfterMessage) {
                yield* scheduleIdleReconciliation(context, turnId, idle.raw);
              }
            } else {
              yield* schedulePromptAdmissionRecovery(context, promptAdmission.recoveryRaw);
            }

            // An HTTP acknowledgement can arrive after the stop that superseded it.
            if (context.interruptedTurnId === turnId)
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session.promptAsync",
                detail: "OpenCode interrupted the turn before accepting the prompt.",
              });
            return {
              threadId: input.threadId,
              turnId,
              ...(context.session.resumeCursor !== undefined
                ? { resumeCursor: context.session.resumeCursor }
                : {}),
            };
          }),
        );
      },
    );

    const interruptTurn: OpenCodeAdapterShape["interruptTurn"] = Effect.fn("interruptTurn")(
      function* (threadId, turnId) {
        const context = yield* ensureSessionContext(sessions, threadId);
        if (turnId !== undefined && turnId !== context.activeTurnId) return;
        if (context.cancellation) return yield* Deferred.await(context.cancellation.completion);
        if (yield* Ref.get(context.stopped)) return;
        const cancellation: OpenCodeCancellation = {
          rootStopped: Deferred.makeUnsafe<void>(),
          turnId: context.activeTurnId,
          completion: Deferred.makeUnsafe<void, ProviderAdapterRequestError>(),
        };
        context.cancellation = cancellation;
        if (context.pendingIdleReconciliation) {
          const pending = context.pendingIdleReconciliation;
          cancellation.idle = pending.raw;
          yield* cancelIdleReconciliation(context);
        }
        // The session owns the HTTP request. Disconnecting one caller cannot
        // strand other callers or cause a second abort on the same turn.
        const abort = runOpenCodeSdk("session.abort", (signal) =>
          context.client.session.abort({ sessionID: context.openCodeSessionId }, { signal }),
        ).pipe(
          Effect.timeout("10 seconds"),
          Effect.mapError((cause) =>
            OpenCodeRuntimeError.is(cause)
              ? toRequestError(cause)
              : new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "session.abort",
                  detail: "OpenCode did not confirm the stop within 10 seconds.",
                  cause,
                }),
          ),
          Effect.asVoid,
        );
        const stopTree = Effect.gen(function* () {
          const root = yield* Effect.raceFirst(
            abort,
            Deferred.await(cancellation.rootStopped),
          ).pipe(Effect.result);
          if (root._tag === "Success") yield* Deferred.succeed(cancellation.rootStopped, undefined);
          const children = yield* abortOpenCodeDescendants(
            context.client,
            context.openCodeSessionId,
          ).pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError((cause) =>
              OpenCodeRuntimeError.is(cause)
                ? toRequestError(cause)
                : new ProviderAdapterRequestError({
                    provider: PROVIDER,
                    method: "session.abort",
                    detail: "OpenCode child sessions did not stop within 10 seconds.",
                    cause,
                  }),
            ),
            Effect.result,
          );
          // A late abort event can confirm the root while child requests finish.
          if (root._tag === "Failure" && !(yield* Deferred.isDone(cancellation.rootStopped)))
            return yield* root.failure;
          if (children._tag === "Failure") return yield* children.failure;
        });
        yield* Effect.raceFirst(stopTree, Deferred.await(cancellation.completion)).pipe(
          Effect.tap(() =>
            cancellation.turnId
              ? confirmInterrupted(context, cancellation.turnId)
              : Effect.sync(() => {
                  context.reconcileIdleStatus = true;
                }),
          ),
          Effect.tapError(() =>
            Effect.gen(function* () {
              if (context.cancellation === cancellation) delete context.cancellation;
              if (
                cancellation.turnId &&
                cancellation.idle &&
                !(yield* Deferred.isDone(cancellation.rootStopped))
              )
                yield* scheduleIdleReconciliation(context, cancellation.turnId, cancellation.idle);
            }),
          ),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (context.cancellation === cancellation) delete context.cancellation;
              Deferred.doneUnsafe(cancellation.completion, exit);
            }),
          ),
          Effect.forkIn(context.sessionScope),
        );
        return yield* Deferred.await(cancellation.completion);
      },
    );

    const respondToRequest: OpenCodeAdapterShape["respondToRequest"] = Effect.fn(
      "respondToRequest",
    )(function* (threadId, requestId, decision) {
      const context = yield* ensureSessionContext(sessions, threadId);
      if (!context.pendingPermissions.has(requestId)) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "permission.reply",
          detail: `Unknown pending permission request: ${requestId}`,
        });
      }

      yield* runOpenCodeSdk("permission.reply", () =>
        context.client.permission.reply({
          requestID: requestId,
          reply: toOpenCodePermissionReply(decision),
        }),
      ).pipe(Effect.mapError(toRequestError));
    });

    const respondToUserInput: OpenCodeAdapterShape["respondToUserInput"] = Effect.fn(
      "respondToUserInput",
    )(function* (threadId, requestId, answers) {
      const context = yield* ensureSessionContext(sessions, threadId);
      const request = context.pendingQuestions.get(requestId);
      if (!request) {
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "question.reply",
          detail: `Unknown pending user-input request: ${requestId}`,
        });
      }

      yield* runOpenCodeSdk("question.reply", () =>
        context.client.question.reply({
          requestID: requestId,
          answers: toOpenCodeQuestionAnswers(request, answers),
        }),
      ).pipe(Effect.mapError(toRequestError));
    });

    const stopSession: OpenCodeAdapterShape["stopSession"] = Effect.fn("stopSession")(
      function* (threadId) {
        const context = sessions.get(threadId);
        if (!context) {
          return yield* new ProviderAdapterSessionNotFoundError({
            provider: PROVIDER,
            threadId,
          });
        }
        const stopped = yield* stopOpenCodeContext(context);
        if (sessions.get(threadId) !== context) return;
        deleteContextIfCurrent(context);
        if (!stopped) {
          return;
        }
        yield* emit({
          ...(yield* buildEventBase({ threadId })),
          type: "session.exited",
          payload: {
            reason: "Session stopped.",
            recoverable: false,
            exitKind: "graceful",
          },
        });
      },
    );

    const listSessions: OpenCodeAdapterShape["listSessions"] = () =>
      Effect.sync(() => [...sessions.values()].map((context) => context.session));

    const hasSession: OpenCodeAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => sessions.has(threadId));

    const readThread: OpenCodeAdapterShape["readThread"] = Effect.fn("readThread")(
      function* (threadId) {
        const context = yield* ensureSessionContext(sessions, threadId);
        const messages = yield* runOpenCodeSdk("session.messages", () =>
          context.client.session.messages({
            sessionID: context.openCodeSessionId,
          }),
        ).pipe(Effect.mapError(toRequestError));

        const turns: Array<OpenCodeTurnSnapshot> = [];
        for (const entry of messages.data ?? []) {
          if (entry.info.role === "assistant") {
            turns.push({
              id: TurnId.make(entry.info.id),
              items: [entry.info, ...entry.parts],
            });
          }
        }

        return {
          threadId,
          turns,
        };
      },
    );

    const rollbackThread: OpenCodeAdapterShape["rollbackThread"] = Effect.fn("rollbackThread")(
      function* (threadId, numTurns) {
        const context = yield* ensureSessionContext(sessions, threadId);
        const messages = yield* runOpenCodeSdk("session.messages", () =>
          context.client.session.messages({
            sessionID: context.openCodeSessionId,
          }),
        ).pipe(Effect.mapError(toRequestError));

        const assistantMessages = (messages.data ?? []).filter(
          (entry) => entry.info.role === "assistant",
        );
        const targetIndex = assistantMessages.length - numTurns - 1;
        const target = targetIndex >= 0 ? assistantMessages[targetIndex] : null;
        yield* runOpenCodeSdk("session.revert", () =>
          context.client.session.revert({
            sessionID: context.openCodeSessionId,
            ...(target ? { messageID: target.info.id } : {}),
          }),
        ).pipe(Effect.mapError(toRequestError));

        return yield* readThread(threadId);
      },
    );

    const stopAll: OpenCodeAdapterShape["stopAll"] = () =>
      Effect.gen(function* () {
        const contexts = [...sessions.values()];
        sessions.clear();
        // `stopOpenCodeContext` is typed as never-failing — SDK aborts are
        // already `Effect.ignore`'d inside it. `ignoreCause` here also
        // swallows defects from throwing finalizers so one bad close can't
        // interrupt the sibling fibers. Same pattern as the layer finalizer.
        yield* Effect.forEach(
          contexts,
          (context) => Effect.ignoreCause(stopOpenCodeContext(context)),
          { concurrency: "unbounded", discard: true },
        );
      });

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
      },
      startSession,
      sendTurn,
      interruptTurn,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      readThread,
      rollbackThread,
      stopAll,
      get streamEvents() {
        return Stream.fromQueue(runtimeEvents);
      },
    } satisfies OpenCodeAdapterShape;
  });
}
