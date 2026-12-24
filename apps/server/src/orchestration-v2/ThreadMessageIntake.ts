import { MessageId } from "@notcodex/contracts";
import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationThread,
} from "@notcodex/contracts";
import { canSteerMessage, isSteeringProvider } from "@notcodex/shared/waitingRuns";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import { requireThread, requireThreadNotArchived } from "../orchestration/commandInvariants.ts";
import { withEventBase } from "../orchestration/eventBase.ts";

type MessageCommand = Extract<
  OrchestrationCommand,
  { type: "message.dispatch" | "thread.turn.start" }
>;

// Both clients share the same plan validation, lifecycle changes and atomic
// message/run commit. Modes always come from the target thread.
export const dispatchMessage = Effect.fn("ThreadMessageIntake.dispatch")(function* (
  command: MessageCommand,
  readModel: OrchestrationReadModel,
  deferredLaunch?: Extract<
    OrchestrationEvent,
    { type: "thread.turn-start-requested" }
  >["payload"]["deferredLaunch"],
  hasMaintenanceTurn = false,
  parkSteer = false,
) {
  const input =
    command.type === "message.dispatch"
      ? command
      : { ...command.message, sourcePlanRef: command.sourceProposedPlan };
  const createdAt =
    command.type === "message.dispatch"
      ? DateTime.formatIso(yield* DateTime.now)
      : command.createdAt;
  const targetThread = yield* requireThreadNotArchived({
    readModel,
    command,
    threadId: command.threadId,
  });
  const steer =
    command.type === "message.dispatch" && command.dispatchMode.type === "steer_active"
      ? command.dispatchMode
      : undefined;
  const active = targetThread.session;
  const restart =
    command.type === "message.dispatch" && command.dispatchMode.type === "restart_active";
  if (
    restart &&
    (!active?.activeTurnId ||
      active.status !== "running" ||
      hasMaintenanceTurn ||
      input.sourcePlanRef ||
      (!input.text.trim() && !input.attachments.length))
  ) {
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: "Restart requires an active run and a new user message.",
    });
  }
  if (
    steer &&
    ((!parkSteer &&
      (active?.status !== "running" ||
        !isSteeringProvider(active.providerName) ||
        !active.activeTurnId ||
        ("targetTurnId" in steer && steer.targetTurnId !== active.activeTurnId))) ||
      input.sourcePlanRef ||
      (!input.text.trim() && !input.attachments.length))
  )
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: "This message cannot steer the active turn. Send it as a new turn.",
    });
  const sourceProposedPlan = input.sourcePlanRef;
  const sourceThread = sourceProposedPlan
    ? yield* requireThread({
        readModel,
        command,
        threadId: sourceProposedPlan.threadId,
      })
    : null;
  const sourcePlan =
    sourceProposedPlan && sourceThread
      ? sourceThread.proposedPlans.find((entry) => entry.id === sourceProposedPlan.planId)
      : null;
  if (sourceProposedPlan && !sourcePlan) {
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: `Proposed plan '${sourceProposedPlan.planId}' does not exist on thread '${sourceProposedPlan.threadId}'.`,
    });
  }
  if (sourceThread && sourceThread.projectId !== targetThread.projectId) {
    return yield* new OrchestrationCommandInvariantError({
      commandType: command.type,
      detail: `Proposed plan '${sourceProposedPlan?.planId}' belongs to thread '${sourceThread.id}' in a different project.`,
    });
  }
  // Starting a command during live work can replace the current task.
  // Skills need a new turn to load, and maintenance turns accept no input.
  const waitForTurn =
    parkSteer ||
    (command.type === "message.dispatch" &&
      active?.status === "running" &&
      isSteeringProvider(active.providerName) &&
      (steer || command.dispatchMode.type === "start_immediately") &&
      (hasMaintenanceTurn ||
        !canSteerMessage(active.providerName, input.text, input.attachments.length > 0)));
  const queueMode =
    waitForTurn ||
    (command.type === "message.dispatch" && command.dispatchMode.type === "queue_after_active")
      ? { queueAfterActive: true as const }
      : {};
  const base = {
    aggregateKind: "thread" as const,
    aggregateId: command.threadId,
    occurredAt: createdAt,
    commandId: command.commandId,
  };
  const userMessageEvent: Omit<OrchestrationEvent, "sequence"> = {
    ...(yield* withEventBase(base)),
    type: "thread.message-sent",
    payload: {
      threadId: command.threadId,
      messageId: input.messageId,
      ...queueMode,
      role: "user",
      text: input.text,
      attachments: input.attachments,
      turnId: steer && !waitForTurn ? (active?.activeTurnId ?? null) : null,
      streaming: false,
      createdAt: createdAt,
      updatedAt: createdAt,
    },
  };
  const turnStartRequestedEvent: Omit<OrchestrationEvent, "sequence"> = {
    ...(yield* withEventBase(base)),
    causationEventId: userMessageEvent.eventId,
    type: "thread.turn-start-requested",
    payload: {
      threadId: command.threadId,
      messageId: input.messageId,
      ...queueMode,
      ...(parkSteer && steer && "targetRunId" in steer
        ? { steerWhenReadyRunId: steer.targetRunId }
        : {}),
      ...(waitForTurn && !steer ? { queuedFrom: { type: "start_immediately" as const } } : {}),
      ...(deferredLaunch ? { deferredLaunch } : {}),
      ...(command.type === "message.dispatch" && command.compactBeforeSend
        ? { compactBeforeSend: command.compactBeforeSend }
        : {}),
      ...(command.freshContext ? { freshContext: true } : {}),
      ...(command.type === "message.dispatch" ? { creationSource: command.creationSource } : {}),
      ...(command.modelSelection !== undefined ? { modelSelection: command.modelSelection } : {}),
      ...(command.titleSeed !== undefined ? { titleSeed: command.titleSeed } : {}),
      runtimeMode: targetThread.runtimeMode,
      interactionMode: targetThread.interactionMode,
      ...(sourceProposedPlan !== undefined ? { sourceProposedPlan } : {}),
      createdAt: createdAt,
    },
  };
  const lifecycleResetEvents = yield* threadActivityEvents(command, targetThread, createdAt);
  // Commit both requests together. Keep the user's request last so its ID
  // owns the receipt, and let the existing queue hold it on provider failure.
  if (command.type === "message.dispatch" && command.compactBeforeSend) {
    const message = yield* withEventBase(base);
    const messageId = MessageId.make(message.eventId);
    lifecycleResetEvents.push(
      {
        ...message,
        type: "thread.message-sent",
        payload: {
          threadId: command.threadId,
          messageId,
          role: "user",
          text: "/compact",
          attachments: [],
          turnId: null,
          streaming: false,
          createdAt,
          updatedAt: createdAt,
        },
      },
      {
        ...(yield* withEventBase(base)),
        causationEventId: message.eventId,
        type: "thread.turn-start-requested",
        payload: {
          threadId: command.threadId,
          messageId,
          createdAt,
          creationSource: command.creationSource,
          modelSelection: targetThread.modelSelection,
          runtimeMode: targetThread.runtimeMode,
          interactionMode: targetThread.interactionMode,
        },
      },
    );
  }
  return [
    ...lifecycleResetEvents,
    userMessageEvent,
    ...(restart || (steer && !waitForTurn) ? [] : [turnStartRequestedEvent]),
  ];
});

export const threadActivityEvents = Effect.fn("ThreadMessageIntake.threadActivityEvents")(
  function* (
    command: Pick<MessageCommand, "commandId" | "threadId">,
    targetThread: OrchestrationThread,
    createdAt: string,
  ) {
    // Real activity resets ANY override: it wakes an explicitly settled
    // thread, and it clears a keep-active pin back to neutral so the
    // thread can auto-settle again after this burst of work goes stale.
    // A snooze clears the same way — sending a message to a snoozed
    // thread is the user re-engaging, so the return ticket is spent.
    const lifecycleResetEvents: Array<Omit<OrchestrationEvent, "sequence">> = [];
    if (targetThread.settledOverride !== null) {
      lifecycleResetEvents.push({
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: createdAt,
          commandId: command.commandId,
        })),
        type: "thread.unsettled",
        payload: {
          threadId: command.threadId,
          reason: "activity",
          updatedAt: createdAt,
        },
      });
    }
    if (targetThread.snoozedUntil != null) {
      lifecycleResetEvents.push({
        ...(yield* withEventBase({
          aggregateKind: "thread",
          aggregateId: command.threadId,
          occurredAt: createdAt,
          commandId: command.commandId,
        })),
        type: "thread.unsnoozed",
        payload: {
          threadId: command.threadId,
          reason: "activity",
          updatedAt: createdAt,
        },
      });
    }

    return lifecycleResetEvents;
  },
);
