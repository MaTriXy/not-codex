/**
 * ProviderAdapter - Provider-specific runtime adapter contract.
 *
 * Defines the provider-native session/protocol operations that `ProviderService`
 * routes to after resolving the target provider. Implementations should focus
 * on provider behavior only and avoid cross-provider orchestration concerns.
 *
 * @module ProviderAdapter
 */
import type {
  StopSubagentInput,
  StopSubagentResult,
  ApprovalRequestId,
  ModelSelection,
  NativeForkPoint,
  ProviderApprovalDecision,
  ProviderDriverKind,
  ProviderUserInputAnswers,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ThreadId,
  ProviderTurnStartResult,
  TurnId,
} from "@notcodex/contracts";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type ProviderSessionModelSwitchMode = "in-session" | "unsupported";

export interface ProviderAdapterCapabilities {
  /**
   * Declares whether changing the model on an existing session is supported.
   */
  readonly sessionModelSwitch: ProviderSessionModelSwitchMode;
}

export interface ProviderThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<unknown>;
}

export interface ProviderThreadSnapshot {
  readonly threadId: ThreadId;
  readonly turns: ReadonlyArray<ProviderThreadTurnSnapshot>;
}

export interface ProviderAdapterShape<TError> {
  /**
   * Provider kind implemented by this adapter.
   */
  readonly provider: ProviderDriverKind;
  readonly capabilities: ProviderAdapterCapabilities;
  /**
   * Start a provider-backed session.
   */
  readonly startSession: (
    // Only the matching Claude instance can adopt tasks from a pre-upgrade session.
    input: ProviderSessionStartInput & {
      readonly previousClaudeTaskCursor?: unknown;
      readonly prepareAfterRefresh?: Effect.Effect<void>;
    },
    fork?: NativeForkPoint,
  ) => Effect.Effect<ProviderSession & { readonly nativeForkId?: string }, TError>;

  /**
   * Send a turn to an active provider session.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
    // Run after preparation, before starting a turn or transferring history.
    // Cancellation interrupts this effect. Never send a prompt if it does.
    onPromptOffer?: Effect.Effect<void>,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  /** Update a live session without starting a process or delivering a prompt. */
  readonly applyModelSelection?: (
    threadId: ThreadId,
    selection: ModelSelection,
  ) => Effect.Effect<void>;

  /** Stop only the matching live launch. Never recover a session for this request. */
  readonly stopSubagent?: (input: StopSubagentInput) => Effect.Effect<StopSubagentResult>;

  /**
   * Interrupt an active turn.
   */
  readonly interruptTurn: (threadId: ThreadId, turnId?: TurnId) => Effect.Effect<void, TError>;

  /**
   * Respond to an interactive approval request.
   */
  readonly respondToRequest: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, TError>;

  /**
   * Respond to a structured user-input request.
   */
  readonly respondToUserInput: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, TError>;

  /**
   * Stop one provider session.
   */
  readonly stopSession: (threadId: ThreadId) => Effect.Effect<void, TError>;

  /**
   * List currently active provider sessions for this adapter.
   */
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;
  /** Includes background work that outlives a native turn. Never closes a session. */
  readonly hasProviderWork?: Effect.Effect<boolean>;
  /** Return false while the installation still has active sessions. */
  readonly releaseIdleSessionsForUpdate?: Effect.Effect<boolean>;
  /** Revalidate a resumable idle process immediately before the next normal send. */
  readonly shouldRefreshSession?: (session: ProviderSession) => Effect.Effect<boolean>;

  /**
   * Check whether this adapter owns an active session id.
   */
  readonly hasSession: (threadId: ThreadId) => Effect.Effect<boolean>;

  /**
   * Read a provider thread snapshot.
   */
  readonly readThread: (threadId: ThreadId) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Roll back a provider thread by N turns.
   */
  readonly rollbackThread: (
    threadId: ThreadId,
    numTurns: number,
  ) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Stop all sessions owned by this adapter.
   */
  readonly stopAll: () => Effect.Effect<void, TError>;

  /**
   * Canonical runtime event stream emitted by this adapter.
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
}
