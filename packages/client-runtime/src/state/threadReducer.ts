import {
  invalidatesUnsentRun,
  invalidatesPreparedRun,
  releaseWaitingRuns,
  moveWaitingRun,
  withdrawAssistantMessage,
  projectMessageText,
} from "@notcodex/shared/waitingRuns";
import { progressText } from "@notcodex/shared/threadText";
import { pipe } from "effect/Function";
import * as Arr from "effect/Array";
import * as O from "effect/Order";
import { RunId } from "@notcodex/contracts";
import type {
  MessageId,
  OrchestrationCheckpointSummary,
  OrchestrationEvent,
  OrchestrationV2ThreadTextDelta,
  OrchestrationLatestTurn,
  OrchestrationMessage,
  OrchestrationSession,
  OrchestrationThread,
  OrchestrationThreadActivity,
  TurnId,
} from "@notcodex/contracts";

function heldQueuePatch(thread: OrchestrationThread, hold: boolean | undefined) {
  return hold && thread.waitingRuns?.length
    ? { waitingRuns: thread.waitingRuns.map((run) => ({ ...run, queueHeld: true })) }
    : undefined;
}

export type ThreadDetailReducerResult =
  | { readonly kind: "updated"; readonly thread: OrchestrationThread }
  | { readonly kind: "deleted" }
  | { readonly kind: "unchanged" };

const proposedPlanOrder = O.combine<OrchestrationThread["proposedPlans"][number]>(
  O.mapInput(O.String, (p) => p.createdAt),
  O.mapInput(O.String, (p) => p.id),
);

const checkpointOrder = O.mapInput(
  O.Number,
  (cp: OrchestrationThread["checkpoints"][number]) =>
    cp.checkpointTurnCount ?? Number.MAX_SAFE_INTEGER,
);

const activityOrder = O.combineAll<OrchestrationThreadActivity>([
  O.mapInput(O.Number, (a) => a.sequence ?? Number.MAX_SAFE_INTEGER),
  O.mapInput(O.String, (a) => a.createdAt),
  O.mapInput(O.String, (a) => a.id),
]);

// Per-array id index so the streaming append path can reject a re-delivered
// id without rescanning the history. Only arrays this reducer produced are
// indexed: presence also proves the array is activityOrder-sorted, which
// snapshot-loaded arrays (DB order, null sequences first) are not.
const activityIdIndex = new WeakMap<
  ReadonlyArray<OrchestrationThreadActivity>,
  Set<OrchestrationThreadActivity["id"]>
>();

/**
 * Matches the validity rule in `deriveLatestContextWindowSnapshot` (and the
 * server's snapshot-side `dropStaleContextWindowActivities`): rows without a
 * finite, non-negative `usedTokens` are skipped during the consumer's backward
 * walk, so they must not replace an earlier resolvable row here.
 */
function isResolvableContextWindowActivity(activity: OrchestrationThreadActivity): boolean {
  if (activity.kind !== "context-window.updated") {
    return false;
  }
  const payload =
    activity.payload && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : null;
  const usedTokens = payload?.usedTokens;
  return typeof usedTokens === "number" && Number.isFinite(usedTokens) && usedTokens >= 0;
}

/**
 * Apply a single orchestration event to an `OrchestrationThread`, returning
 * the updated thread, a deletion signal, or an "unchanged" marker when the
 * event doesn't affect this thread.
 *
 * This is a pure reducer operating on contract types. UI-specific mapping
 * (e.g. resolving attachment preview URLs, normalising model slugs, adding
 * scoped fields like `environmentId`) is the caller's responsibility.
 */
export function applyThreadDetailEvent(
  thread: OrchestrationThread,
  event: OrchestrationEvent,
): ThreadDetailReducerResult {
  const clearPreparation = thread.failedPreparationRunId && invalidatesPreparedRun(event);
  const clearResume = thread.resumableRunId && invalidatesUnsentRun(event);
  const clearNative = thread.nativeResumeRunId && invalidatesPreparedRun(event);
  if (clearPreparation || clearResume || clearNative) {
    const cleared = {
      ...thread,
      ...(clearPreparation ? { failedPreparationRunId: undefined } : {}),
      ...(clearResume ? { resumableRunId: undefined } : {}),
      ...(clearNative ? { nativeResumeRunId: undefined } : {}),
    };
    const result = reduceThreadDetailEvent(cleared, event);
    return result.kind === "unchanged" ? { kind: "updated", thread: cleared } : result;
  }
  return reduceThreadDetailEvent(thread, event);
}

type TextUpdate = {
  [T in "thread.message-sent" | "thread.proposed-plan-upserted" | "thread.activity-appended"]: Pick<
    Extract<OrchestrationEvent, { type: T }>,
    "type" | "payload" | "occurredAt"
  >;
}["thread.message-sent" | "thread.proposed-plan-upserted" | "thread.activity-appended"];

// Reuse the normal projection rules, including turn settlement, checkpoint
// rebinding and ordering. A missing prefix must trigger a fresh snapshot.
export function applyThreadTextDelta(
  thread: OrchestrationThread,
  delta: OrchestrationV2ThreadTextDelta,
): ThreadDetailReducerResult | null {
  const { id, occurredAt, offset, chunk } = delta;
  switch (delta.target) {
    case "message": {
      const row = thread.messages.find((message) => message.id === id);
      if (!row || !row.streaming || row.role !== "assistant" || row.text.length !== offset)
        return null;
      return reduceThreadDetailEvent(thread, {
        type: "thread.message-sent",
        occurredAt,
        payload: {
          threadId: thread.id,
          messageId: row.id,
          turnId: row.turnId,
          role: "assistant",
          text: delta.done && chunk ? row.text + chunk : chunk,
          streaming: !delta.done,
          createdAt: occurredAt,
          updatedAt: occurredAt,
        },
      });
    }
    case "plan": {
      const row = thread.proposedPlans.find((plan) => plan.id === id);
      if (
        !row ||
        row.implementedAt ||
        row.implementationThreadId ||
        row.planMarkdown.length !== offset
      )
        return null;
      return reduceThreadDetailEvent(thread, {
        type: "thread.proposed-plan-upserted",
        occurredAt,
        payload: {
          threadId: thread.id,
          proposedPlan: {
            ...row,
            planMarkdown: row.planMarkdown + chunk,
            updatedAt: delta.updatedAt ?? occurredAt,
          },
        },
      });
    }
    case "turn-item": {
      const row = thread.activities.find((activity) => activity.id === id);
      if (!row) return null;
      const body = progressText(row);
      if (!body || body.text.length !== offset) return null;
      const text = body.text + chunk;
      return reduceThreadDetailEvent(thread, {
        type: "thread.activity-appended",
        occurredAt,
        payload: {
          threadId: thread.id,
          activity: {
            ...row,
            createdAt: delta.createdAt ?? occurredAt,
            sequence: delta.activitySequence,
            payload:
              row.kind === "task.progress"
                ? { ...body.payload, detail: text, summary: text }
                : { detail: text },
          },
        },
      });
    }
  }
}

function reduceThreadDetailEvent(
  thread: OrchestrationThread,
  event: OrchestrationEvent | TextUpdate,
): ThreadDetailReducerResult {
  switch (event.type) {
    // ── Project events (irrelevant to thread detail) ────────────────
    case "project.created":
    case "project.meta-updated":
    case "project.deleted":
      return { kind: "unchanged" };

    // ── Thread lifecycle ────────────────────────────────────────────
    case "thread.created":
      return {
        kind: "updated",
        thread: {
          id: event.payload.threadId,
          projectId: event.payload.projectId,
          title: event.payload.title,
          modelSelection: event.payload.modelSelection,
          runtimeMode: event.payload.runtimeMode,
          interactionMode: event.payload.interactionMode,
          branch: event.payload.branch,
          worktreePath: event.payload.worktreePath,
          ...(event.payload.sideChatOf ? { sideChatOf: event.payload.sideChatOf } : {}),
          ...(event.payload.forkedFrom ? { forkedFrom: event.payload.forkedFrom } : {}),
          ...(event.payload.pullRequestDiscovery !== undefined
            ? { pullRequestDiscovery: event.payload.pullRequestDiscovery }
            : {}),
          ...(event.payload.linkedPullRequest
            ? {
                linkedPullRequest: event.payload.linkedPullRequest,
                additionalPullRequests: event.payload.additionalPullRequests ?? null,
              }
            : {}),
          latestTurn: null,
          createdAt: event.payload.createdAt,
          updatedAt: event.payload.updatedAt,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          unsettledAt: null,
          snoozedUntil: null,
          snoozedAt: null,
          deletedAt: null,
          messages: [],
          proposedPlans: [],
          activities: [],
          checkpoints: [],
          session: null,
        },
      };

    case "thread.deleted":
      return { kind: "deleted" };

    case "thread.archived":
      return {
        kind: "updated",
        thread: {
          ...thread,
          ...(thread.waitingRuns?.length ? { waitingRuns: [] } : {}),
          archivedAt: event.payload.archivedAt,
          titleRegeneration: null,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.unarchived":
      return {
        kind: "updated",
        thread: { ...thread, archivedAt: null, updatedAt: event.payload.updatedAt },
      };

    case "thread.settled":
      return {
        kind: "updated",
        thread: {
          ...thread,
          settledOverride: "settled",
          settledAt: event.payload.settledAt,
          unsettledAt: null,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.unsettled":
      return {
        kind: "updated",
        thread: {
          ...thread,
          settledOverride: event.payload.reason === "user" ? "active" : null,
          settledAt: null,
          // A thread already pinned active keeps its re-entry stamp: the
          // activity reset that clears the pin must not reorder the list.
          unsettledAt:
            thread.settledOverride === "active"
              ? (thread.unsettledAt ?? null)
              : event.payload.updatedAt,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.snoozed":
      return {
        kind: "updated",
        thread: {
          ...thread,
          snoozedUntil: event.payload.snoozedUntil,
          snoozedAt: event.payload.snoozedAt,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.unsnoozed":
      return {
        kind: "updated",
        thread: {
          ...thread,
          snoozedUntil: null,
          snoozedAt: null,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.pinned":
      return {
        kind: "updated",
        thread: {
          ...thread,
          pinnedAt: event.payload.pinnedAt,
          ...(event.payload.pinOrderKey !== undefined
            ? { pinOrderKey: event.payload.pinOrderKey }
            : {}),
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.unpinned":
      return {
        kind: "updated",
        thread: {
          ...thread,
          pinnedAt: null,
          pinOrderKey: null,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.pin-reordered":
      return {
        kind: "updated",
        thread: {
          ...thread,
          pinOrderKey: event.payload.orderKey,
          updatedAt: event.payload.updatedAt,
        },
      };

    // ── Thread metadata ─────────────────────────────────────────────
    case "thread.meta-updated":
      return {
        kind: "updated",
        thread: {
          ...thread,
          ...(event.payload.workspaceMove
            ? {
                projectId: event.payload.workspaceMove.projectId,
                session: null,
                providerSwitchTarget: thread.modelSelection.instanceId,
              }
            : {}),
          ...(event.payload.providerSwitch && event.payload.modelSelection
            ? {
                providerSwitchTarget:
                  event.payload.modelSelection.instanceId === thread.session?.providerInstanceId
                    ? null
                    : event.payload.modelSelection.instanceId,
              }
            : {}),
          ...(event.payload.queueRelease && thread.waitingRuns
            ? {
                waitingRuns: releaseWaitingRuns(
                  thread.waitingRuns,
                  event.payload.queueRelease.runId,
                ),
              }
            : {}),
          ...(event.payload.queueMove && thread.waitingRuns
            ? {
                waitingRuns:
                  moveWaitingRun(thread.waitingRuns, event.payload.queueMove) ?? thread.waitingRuns,
              }
            : {}),
          ...(event.payload.toolOverrides !== undefined
            ? { toolOverrides: event.payload.toolOverrides }
            : {}),
          ...(event.payload.title !== undefined ? { title: event.payload.title } : {}),
          ...(event.payload.titleRegeneration !== undefined
            ? { titleRegeneration: event.payload.titleRegeneration }
            : {}),
          ...(event.payload.modelSelection !== undefined
            ? { modelSelection: event.payload.modelSelection }
            : {}),
          ...(event.payload.branch !== undefined ? { branch: event.payload.branch } : {}),
          ...(event.payload.worktreePath !== undefined
            ? { worktreePath: event.payload.worktreePath }
            : {}),
          ...(event.payload.pullRequestDiscovery !== undefined
            ? { pullRequestDiscovery: event.payload.pullRequestDiscovery }
            : {}),
          ...(event.payload.linkedPullRequest !== undefined
            ? {
                linkedPullRequest: event.payload.linkedPullRequest,
                additionalPullRequests: event.payload.additionalPullRequests ?? null,
              }
            : {}),
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.runtime-mode-set":
      return {
        kind: "updated",
        thread: {
          ...thread,
          runtimeMode: event.payload.runtimeMode,
          updatedAt: event.payload.updatedAt,
        },
      };

    case "thread.interaction-mode-set":
      return {
        kind: "updated",
        thread: {
          ...thread,
          interactionMode: event.payload.interactionMode,
          updatedAt: event.payload.updatedAt,
        },
      };

    // ── Turn lifecycle ──────────────────────────────────────────────
    case "thread.turn-start-requested":
      if (event.payload.queueAfterActive) {
        const runId = RunId.make(event.eventId);
        if (thread.waitingRuns?.some((run) => run.runId === runId)) return { kind: "unchanged" };
        return {
          kind: "updated",
          thread: {
            ...thread,
            waitingRuns: [
              ...(thread.waitingRuns ?? []),
              {
                runId,
                messageId: event.payload.messageId,
                ...(event.payload.freshContext ? { freshContext: true } : {}),
                ...(thread.waitingRuns?.[0]?.queueHeld ? { queueHeld: true } : {}),
              },
            ],
          },
        };
      }
      return {
        kind: "updated",
        thread: {
          ...thread,
          ...(event.payload.modelSelection !== undefined
            ? { modelSelection: event.payload.modelSelection }
            : {}),
          ...(event.payload.releasedRunId || event.payload.manualContinuationOfRunId
            ? {
                waitingRuns:
                  event.payload.preparationRetry || event.payload.manualContinuationOfRunId
                    ? releaseWaitingRuns(thread.waitingRuns ?? [], undefined)
                    : (thread.waitingRuns?.filter(
                        (run) => run.runId !== event.payload.releasedRunId,
                      ) ?? []),
              }
            : {}),
          runtimeMode: event.payload.runtimeMode,
          interactionMode: event.payload.interactionMode,
          updatedAt: event.occurredAt,
        },
      };

    case "thread.turn-interrupt-requested": {
      const held = heldQueuePatch(thread, event.payload.holdQueue);

      if (event.payload.turnId === undefined) {
        if (thread.waitingRuns?.length) {
          const waitingRuns =
            event.payload.queuedMessageId === undefined
              ? []
              : (held?.waitingRuns ?? thread.waitingRuns).filter(
                  (run) => run.runId !== event.payload.runId,
                );
          if (held || waitingRuns.length !== thread.waitingRuns.length)
            return { kind: "updated", thread: { ...thread, waitingRuns } };
        }
        return { kind: "unchanged" };
      }
      const latestTurn = thread.latestTurn;
      if (latestTurn === null || latestTurn.turnId !== event.payload.turnId) {
        return held ? { kind: "updated", thread: { ...thread, ...held } } : { kind: "unchanged" };
      }
      return {
        kind: "updated",
        thread: {
          ...thread,
          ...held,
          latestTurn: {
            ...latestTurn,
            state: "interrupted",
            startedAt: latestTurn.startedAt ?? event.payload.createdAt,
            completedAt: latestTurn.completedAt ?? event.payload.createdAt,
          },
          updatedAt: event.occurredAt,
        },
      };
    }

    // ── Messages ────────────────────────────────────────────────────
    case "thread.message-sent": {
      if (event.payload.withdrawn) {
        return {
          kind: "updated",
          thread: {
            ...thread,
            ...withdrawAssistantMessage(thread, event.payload),
            updatedAt: event.occurredAt,
          },
        };
      }
      const message: OrchestrationMessage = {
        id: event.payload.messageId,
        role: event.payload.role,
        text: event.payload.text,
        ...(event.payload.attachments !== undefined
          ? { attachments: event.payload.attachments }
          : {}),
        turnId: event.payload.turnId,
        streaming: event.payload.streaming,
        createdAt: event.payload.createdAt,
        updatedAt: event.payload.updatedAt,
      };

      const existingMessage = thread.messages.find((entry) => entry.id === message.id);
      const messages = existingMessage
        ? Arr.map(thread.messages, (entry) =>
            entry.id !== message.id
              ? entry
              : {
                  ...entry,
                  text: projectMessageText(entry.text, event.payload),
                  streaming: message.streaming,
                  ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
                  ...(message.streaming ? {} : { updatedAt: message.updatedAt }),
                  ...(message.attachments !== undefined
                    ? { attachments: message.attachments }
                    : {}),
                },
          )
        : Arr.append(thread.messages, message);
      // Update latestTurn for assistant messages bound to a turn. A completed
      // assistant message only settles the turn once the session is no longer
      // running it — providers may emit several assistant messages per turn
      // (commentary between tool calls), and the turn must stay unsettled
      // until the provider reports turn end. Streaming deltas recompute the
      // same record, so the previous reference is kept when nothing changed.
      const turnStillRunning =
        event.payload.turnId !== null &&
        thread.session?.status === "running" &&
        thread.session.activeTurnId === event.payload.turnId;
      const settlesTurn = !event.payload.streaming && !turnStillRunning;
      const latestTurn = reuseLatestTurn(
        thread.latestTurn,
        event.payload.role === "assistant" &&
          event.payload.turnId !== null &&
          (thread.latestTurn === null || thread.latestTurn.turnId === event.payload.turnId)
          ? {
              turnId: event.payload.turnId,
              state: settlesTurn
                ? thread.latestTurn?.state === "interrupted"
                  ? "interrupted"
                  : thread.latestTurn?.state === "error"
                    ? "error"
                    : "completed"
                : "running",
              requestedAt:
                thread.latestTurn?.turnId === event.payload.turnId
                  ? thread.latestTurn.requestedAt
                  : event.payload.createdAt,
              startedAt:
                thread.latestTurn?.turnId === event.payload.turnId
                  ? (thread.latestTurn.startedAt ?? event.payload.createdAt)
                  : event.payload.createdAt,
              completedAt: settlesTurn
                ? event.payload.updatedAt
                : thread.latestTurn?.turnId === event.payload.turnId
                  ? (thread.latestTurn.completedAt ?? null)
                  : null,
              assistantMessageId: event.payload.messageId,
            }
          : thread.latestTurn,
      );

      // Rebind checkpoint assistant message IDs for assistant messages. The
      // helper hands back the same array when the entry is already bound.
      const checkpoints =
        event.payload.role === "assistant" && event.payload.turnId !== null
          ? rebindCheckpointAssistantMessage(
              thread.checkpoints,
              event.payload.turnId,
              event.payload.messageId,
            )
          : thread.checkpoints;

      return {
        kind: "updated",
        thread: {
          ...thread,
          messages,
          ...(event.payload.steerTargetRunId &&
          thread.waitingRuns?.some((run) => run.messageId === message.id)
            ? { waitingRuns: thread.waitingRuns.filter((run) => run.messageId !== message.id) }
            : {}),
          checkpoints,
          latestTurn,
          updatedAt: event.occurredAt,
        },
      };
    }

    // ── Session ─────────────────────────────────────────────────────
    case "thread.session-set": {
      // Leaving the "running" session status is the turn-end signal: settle a
      // still-running latest turn so its duration reflects the whole turn.
      const settledTurnState = settledTurnStateForSessionStatus(event.payload.session.status);
      const latestTurn = reuseLatestTurn(
        thread.latestTurn,
        event.payload.session.status === "running" && event.payload.session.activeTurnId !== null
          ? {
              turnId: event.payload.session.activeTurnId,
              state: "running",
              requestedAt:
                thread.latestTurn?.turnId === event.payload.session.activeTurnId
                  ? thread.latestTurn.requestedAt
                  : event.payload.session.updatedAt,
              startedAt:
                thread.latestTurn?.turnId === event.payload.session.activeTurnId
                  ? (thread.latestTurn.startedAt ?? event.payload.session.updatedAt)
                  : event.payload.session.updatedAt,
              completedAt: null,
              assistantMessageId:
                thread.latestTurn?.turnId === event.payload.session.activeTurnId
                  ? thread.latestTurn.assistantMessageId
                  : null,
            }
          : thread.latestTurn !== null &&
              thread.latestTurn.state === "running" &&
              settledTurnState !== null
            ? {
                ...thread.latestTurn,
                state: settledTurnState,
                // A running turn's completedAt can only hold a mid-turn
                // placeholder checkpoint timestamp — the session leaving
                // "running" is the authoritative turn end.
                completedAt: event.payload.session.updatedAt,
              }
            : thread.latestTurn,
      );

      return {
        kind: "updated",
        thread: {
          ...thread,
          session: event.payload.session,
          ...(thread.pendingMergeBackFrom &&
          event.payload.session.status === "running" &&
          event.payload.session.activeTurnId
            ? { pendingMergeBackFrom: undefined }
            : {}),
          ...heldQueuePatch(thread, event.payload.holdQueue),
          ...(event.payload.nativeResumeRunId
            ? { nativeResumeRunId: event.payload.nativeResumeRunId }
            : {}),
          ...(event.payload.resumableRunId ? { resumableRunId: event.payload.resumableRunId } : {}),
          ...(event.payload.failedPreparationRunId
            ? { failedPreparationRunId: event.payload.failedPreparationRunId }
            : {}),
          ...(thread.providerSwitchTarget &&
          thread.providerSwitchTarget === event.payload.session.providerInstanceId
            ? { providerSwitchTarget: null }
            : {}),
          latestTurn,
          updatedAt: event.occurredAt,
        },
      };
    }

    case "thread.session-stop-requested":
      return thread.session === null
        ? thread.waitingRuns?.length
          ? { kind: "updated", thread: { ...thread, waitingRuns: [] } }
          : { kind: "unchanged" }
        : {
            kind: "updated",
            thread: {
              ...thread,
              ...(thread.waitingRuns?.length ? { waitingRuns: [] } : {}),
              session: {
                ...thread.session,
                status: "stopped",
                activeTurnId: null,
                updatedAt: event.payload.createdAt,
              },
              updatedAt: event.occurredAt,
            },
          };

    // ── Proposed plans ──────────────────────────────────────────────
    case "thread.proposed-plan-upserted": {
      const proposedPlan = event.payload.proposedPlan;

      const proposedPlans = pipe(
        thread.proposedPlans,
        Arr.filter((entry) => entry.id !== proposedPlan.id),
        Arr.append(proposedPlan),
        Arr.sort(proposedPlanOrder),
      );

      return {
        kind: "updated",
        thread: { ...thread, proposedPlans, updatedAt: event.occurredAt },
      };
    }

    // ── Checkpoints / turn diffs ────────────────────────────────────
    case "thread.turn-diff-completed": {
      const checkpoint: OrchestrationCheckpointSummary = {
        turnId: event.payload.turnId,
        checkpointTurnCount: event.payload.checkpointTurnCount,
        checkpointRef: event.payload.checkpointRef,
        status: event.payload.status,
        files: event.payload.files,
        assistantMessageId: event.payload.assistantMessageId,
        completedAt: event.payload.completedAt,
      };

      const existing = thread.checkpoints.find((entry) => entry.turnId === checkpoint.turnId);
      // Don't overwrite a non-missing checkpoint with a missing one.
      if (existing && existing.status !== "missing" && checkpoint.status === "missing") {
        return { kind: "unchanged" };
      }

      const checkpoints = pipe(
        thread.checkpoints,
        Arr.filter((entry) => entry.turnId !== checkpoint.turnId),
        Arr.append(checkpoint),
        Arr.sort(checkpointOrder),
      );

      // Mid-turn diff updates produce placeholder checkpoints; record the
      // checkpoint, but don't settle a turn its session is still running.
      const diffTurnStillRunning =
        thread.session?.status === "running" &&
        thread.session.activeTurnId === event.payload.turnId;
      const latestTurn =
        !diffTurnStillRunning &&
        (thread.latestTurn === null || thread.latestTurn.turnId === event.payload.turnId)
          ? {
              turnId: event.payload.turnId,
              state:
                thread.latestTurn?.state === "interrupted" &&
                thread.session?.status === "interrupted"
                  ? "interrupted"
                  : checkpointStatusToTurnState(event.payload.status),
              requestedAt: thread.latestTurn?.requestedAt ?? event.payload.completedAt,
              startedAt: thread.latestTurn?.startedAt ?? event.payload.completedAt,
              completedAt: event.payload.completedAt,
              assistantMessageId: event.payload.assistantMessageId,
            }
          : thread.latestTurn;

      return {
        kind: "updated",
        thread: { ...thread, checkpoints, latestTurn, updatedAt: event.occurredAt },
      };
    }

    // ── Revert ──────────────────────────────────────────────────────
    case "thread.reverted": {
      const checkpoints = pipe(
        thread.checkpoints,
        Arr.filter(
          (entry) =>
            entry.checkpointTurnCount !== undefined &&
            entry.checkpointTurnCount <= event.payload.turnCount,
        ),
        Arr.sort(checkpointOrder),
      );

      const retainedTurnIds = new Set(Arr.map(checkpoints, (entry) => entry.turnId));
      const messages = retainMessagesAfterRevert(thread.messages, retainedTurnIds);
      const proposedPlans = pipe(
        thread.proposedPlans,
        Arr.filter((plan) => plan.turnId === null || retainedTurnIds.has(plan.turnId)),
      );
      const activities = pipe(
        thread.activities,
        Arr.filter((activity) => activity.turnId === null || retainedTurnIds.has(activity.turnId)),
      );
      const latestCheckpoint = checkpoints.at(-1) ?? null;

      return {
        kind: "updated",
        thread: {
          ...thread,
          ...(thread.pendingMergeBackFrom ? { pendingMergeBackFrom: undefined } : {}),
          ...(thread.waitingRuns?.length ? { waitingRuns: [] } : {}),
          checkpoints,
          messages,
          proposedPlans,
          activities,
          latestTurn:
            latestCheckpoint === null
              ? null
              : {
                  turnId: latestCheckpoint.turnId,
                  state: checkpointStatusToTurnState(
                    latestCheckpoint.status as "ready" | "missing" | "error",
                  ),
                  requestedAt: latestCheckpoint.completedAt,
                  startedAt: latestCheckpoint.completedAt,
                  completedAt: latestCheckpoint.completedAt,
                  assistantMessageId: latestCheckpoint.assistantMessageId ?? null,
                },
          updatedAt: event.occurredAt,
        },
      };
    }

    // ── Activities ──────────────────────────────────────────────────
    case "thread.activity-appended": {
      const activity = event.payload.activity;
      // A resolvable context-window update supersedes earlier resolvable ones
      // for the same turn: consumers only read the latest value (walking the
      // array backwards), and providers stream these updates continuously, so
      // retaining the history grows the thread by thousands of rows over a
      // long session. Mirrors the server-side snapshot rule in
      // dropStaleContextWindowActivities; retention stays per turn so a
      // thread.reverted that discards turns can still resolve a value from
      // the turns that survive.
      const supersedesContextWindow = isResolvableContextWindowActivity(activity);
      // Live streams append in order: an unseen id sorting at/after the tail
      // of a known-sorted array appends without re-filtering and re-sorting
      // the whole history on every event. The id set moves forward to the new
      // array; a superseded array falls back to the sorting path.
      let activities: ReadonlyArray<OrchestrationThreadActivity>;
      const ids = activityIdIndex.get(thread.activities);
      const lastActivity = thread.activities.at(-1);
      if (
        !supersedesContextWindow &&
        ids !== undefined &&
        (lastActivity === undefined || activityOrder(lastActivity, activity) <= 0) &&
        !ids.has(activity.id)
      ) {
        activities = Arr.append(thread.activities, activity);
        activityIdIndex.delete(thread.activities);
        ids.add(activity.id);
        activityIdIndex.set(activities, ids);
      } else {
        activities = pipe(
          thread.activities,
          Arr.filter(
            (entry) =>
              entry.id !== activity.id &&
              !(
                supersedesContextWindow &&
                entry.turnId === activity.turnId &&
                isResolvableContextWindowActivity(entry)
              ),
          ),
          Arr.append(activity),
          Arr.sort(activityOrder),
        );
        activityIdIndex.set(activities, new Set(activities.map((entry) => entry.id)));
      }

      return {
        kind: "updated",
        thread: {
          ...thread,
          activities,
          ...(event.payload.mergeBack
            ? { pendingMergeBackFrom: event.payload.mergeBack.threadId }
            : {}),
          updatedAt: event.occurredAt,
        },
      };
    }

    // ── Events that don't mutate thread state directly ──────────────
    case "thread.approval-response-requested":
    case "thread.user-input-response-requested":
    case "thread.checkpoint-revert-requested":
      return { kind: "unchanged" };
  }

  // Forward-compatible: ignore unrecognized event types.
  return { kind: "unchanged" };
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * Turn state to settle a still-running latest turn with when its session
 * leaves the "running" status, or null while the session is (re)starting or
 * running and the turn must stay unsettled.
 */
function settledTurnStateForSessionStatus(
  status: OrchestrationSession["status"],
): "completed" | "interrupted" | "error" | null {
  switch (status) {
    case "idle":
    case "ready":
      return "completed";
    case "error":
      return "error";
    case "interrupted":
    case "stopped":
      return "interrupted";
    case "starting":
    case "running":
      return null;
  }
}

function checkpointStatusToTurnState(
  status: "ready" | "missing" | "error",
): OrchestrationLatestTurn["state"] {
  switch (status) {
    case "ready":
      return "completed";
    case "error":
      return "error";
    case "missing":
      return "completed";
  }
}

/**
 * Returns `previous` when `next` matches it field for field, otherwise `next`.
 * Streaming cases recompute the latest turn on every delta, and keeping the
 * old reference lets selectors and memos keyed on `latestTurn` skip work.
 */
function reuseLatestTurn(
  previous: OrchestrationLatestTurn | null,
  next: OrchestrationLatestTurn | null,
): OrchestrationLatestTurn | null {
  if (previous === null || next === null) {
    return next;
  }
  return previous.turnId === next.turnId &&
    previous.state === next.state &&
    previous.requestedAt === next.requestedAt &&
    previous.startedAt === next.startedAt &&
    previous.completedAt === next.completedAt &&
    previous.assistantMessageId === next.assistantMessageId &&
    previous.sourceProposedPlan?.threadId === next.sourceProposedPlan?.threadId &&
    previous.sourceProposedPlan?.planId === next.sourceProposedPlan?.planId
    ? previous
    : next;
}

/**
 * Points the checkpoint for `turnId` at `messageId`. Returns the input array
 * untouched when no checkpoint needs rebinding, so streaming deltas for an
 * already-bound message do not allocate a new `checkpoints` reference.
 */
function rebindCheckpointAssistantMessage(
  checkpoints: ReadonlyArray<OrchestrationCheckpointSummary>,
  turnId: TurnId,
  messageId: MessageId,
): ReadonlyArray<OrchestrationCheckpointSummary> {
  const needsRebind = checkpoints.some(
    (entry) => entry.turnId === turnId && entry.assistantMessageId !== messageId,
  );
  if (!needsRebind) {
    return checkpoints;
  }
  return Arr.map(checkpoints, (entry) =>
    entry.turnId === turnId ? { ...entry, assistantMessageId: messageId } : entry,
  );
}

function retainMessagesAfterRevert(
  messages: ReadonlyArray<OrchestrationMessage>,
  retainedTurnIds: ReadonlySet<string>,
): OrchestrationMessage[] {
  // Keep messages that belong to a retained turn, plus system messages and
  // messages without a turn binding (pre-turn-0 user messages).
  return Arr.filter(messages, (message) => {
    if (message.role === "system") {
      return true;
    }
    if (message.turnId === null) {
      return true;
    }
    return retainedTurnIds.has(message.turnId);
  });
}
