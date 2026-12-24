/**
 * OrchestrationEngineService - Service interface for orchestration command handling.
 *
 * Owns command validation/dispatch and in-memory read-model updates backed by
 * `OrchestrationEventStore` persistence. It does not own provider process
 * management or transport concerns (e.g. websocket request parsing).
 *
 * Uses Effect `Context.Service` for dependency injection. Command dispatch,
 * replay, and unknown-input decoding all return typed domain errors.
 *
 * @module OrchestrationEngineService
 */
import type {
  PeerAnswer,
  DelegatedAnswer,
  DelegatedCompletion,
  DelegatedTaskOrigin,
  TurnId,
  RunId,
} from "@notcodex/contracts";
import type { EventLog } from "../../orchestration-v2/EventLog.ts";
import type { PeerTaskStart } from "../../peer/TaskGrant.ts";
import type { ProviderCaller, WorktreeHandoff } from "../../orchestration-v2/WorktreeHandoff.ts";
import type { SubscriptionReplay } from "../../persistence/Services/OrchestrationEventStore.ts";
import type {
  OrchestrationClientOrigin,
  ThreadSettlementSettings,
  OrchestrationCommand,
  OrchestrationEvent,
} from "@notcodex/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { OrchestrationDispatchError } from "../Errors.ts";
import type { OrchestrationEventStoreError } from "../../persistence/Errors.ts";

/** Server-only receipt metadata lets intake release unused upload copies. */
export interface CommandDispatchResult {
  readonly sequence: number;
  readonly replayed?: true;
  readonly worktreeContinuation?: boolean;
}

/**
 * OrchestrationEngineShape - Service API for orchestration command and event flow.
 */
export interface OrchestrationEngineShape extends SubscriptionReplay {
  readonly workspaceActivity?: Pick<
    ReturnType<typeof import("../../orchestration-v2/WorkspaceActivity.ts").makeWorkspaceActivity>,
    "reserve"
  >;
  /**
   * Replay persisted orchestration events from an exclusive sequence cursor.
   *
   * @param fromSequenceExclusive - Sequence cursor (exclusive).
   * @param limit - Maximum number of events to read. Defaults to the event
   *   store's page-bounded default. Use replayShell or replayThread for resuming subscriptions.
   * @returns Stream containing ordered events.
   */
  readonly readEvents: (
    fromSequenceExclusive: number,
    limit?: number,
  ) => Stream.Stream<OrchestrationEvent, OrchestrationEventStoreError, never>;

  /** Read a matching receipt without ever deciding or persisting a new command. */
  readonly replayCommand: (
    command: OrchestrationCommand,
  ) => Effect.Effect<CommandDispatchResult | undefined, OrchestrationDispatchError>;

  /**
   * Dispatch a validated orchestration command.
   *
   * @param command - Valid orchestration command.
   * @returns Effect containing the sequence of the persisted event.
   *
   * Dispatch is serialized through an internal queue and deduplicated via
   * command receipts.
   */
  readonly dispatch: (
    command: OrchestrationCommand,
    options?: {
      readonly origin?: OrchestrationClientOrigin;
      /** Server-only. Read the current policy inside the serialized decision. */
      readonly automaticSettlement?: Effect.Effect<ThreadSettlementSettings | undefined>;
      readonly worktreeHandoff?: WorktreeHandoff;
      readonly pullRequestCaller?: ProviderCaller;
      readonly organizationCaller?: ProviderCaller;
      readonly afterRun?: "settle" | "archive";
      readonly taskAnswer?: { readonly origin: DelegatedAnswer; readonly caller: ProviderCaller };
      readonly peerAnswer?: PeerAnswer;
      readonly peerStart?: PeerTaskStart;
      readonly taskNotice?: DelegatedCompletion;
      readonly parentTaskStop?: DelegatedTaskOrigin["parentThreadId"];
      readonly taskCancellation?: ProviderCaller & {
        readonly parentThreadId: DelegatedTaskOrigin["parentThreadId"];
      };
      readonly delegation?: {
        readonly origin: DelegatedTaskOrigin;
        readonly followUpTo?: RunId;
        readonly followUpTurn?: TurnId;
        readonly caller: ProviderCaller;
      };
    },
  ) => Effect.Effect<CommandDispatchResult, OrchestrationDispatchError, never>;

  /**
   * Stream persisted domain events in dispatch order.
   *
   * This is a hot runtime stream (new events only), not a historical replay.
   */
  readonly streamDomainEvents: Stream.Stream<OrchestrationEvent>;

  /**
   * Acquire a domain-event subscription before starting a consumer.
   * The subscription is ready when this effect returns and closes with the scope.
   */
  readonly subscribeDomainEvents: Effect.Effect<
    Stream.Stream<OrchestrationEvent>,
    never,
    Scope.Scope
  >;

  /**
   * The latest sequence reflected in the engine's authoritative command read
   * model (0 if none). Used to gauge how far behind a resuming client is before
   * choosing between an incremental replay and a fresh projected snapshot.
   */
  readonly eventLog?: EventLog;
  readonly latestSequence: Effect.Effect<number, never, never>;
}

/**
 * OrchestrationEngineService - Service tag for orchestration engine access.
 *
 * @example
 * ```ts
 * const program = Effect.gen(function* () {
 *   const engine = yield* OrchestrationEngineService
 *   return yield* engine.dispatch(command)
 * })
 * ```
 */
export class OrchestrationEngineService extends Context.Service<
  OrchestrationEngineService,
  OrchestrationEngineShape
>()("notcodex/orchestration/Services/OrchestrationEngine/OrchestrationEngineService") {}
