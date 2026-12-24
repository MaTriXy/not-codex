import {
  MAX_STREAMING_MESSAGES,
  type EventId,
  type MessageId,
  type OrchestrationMessage,
  type OrchestrationProposedPlan,
  type OrchestrationSubscribeThreadInput,
  type OrchestrationThreadActivity,
  type OrchestrationThreadStreamItem,
  type TurnId,
} from "@notcodex/contracts";
import { progressText } from "@notcodex/shared/threadText";
import * as Stream from "effect/Stream";

type Item = OrchestrationThreadStreamItem;
type MessagePosition = { readonly turnId: TurnId | null; readonly offset: number };

function suffix(previous: string, next: string) {
  return next.length > previous.length && next.slice(0, previous.length) === previous
    ? next.slice(previous.length)
    : null;
}

function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 8) map.delete(map.keys().next().value!);
}

function sameProgressFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (key) =>
        key === "detail" || key === "summary" || (Object.hasOwn(b, key) && a[key] === b[key]),
    )
  );
}

// Keep state on the subscription, never on the durable event or a shared
// broadcast. A snapshot replaces every baseline, including supplied offsets.
export function makeTextEncoder(input: OrchestrationSubscribeThreadInput) {
  const messages = new Map<MessageId, MessagePosition>();
  const plans = new Map<string, OrchestrationProposedPlan>();
  const progress = new Map<EventId, OrchestrationThreadActivity>();
  const clear = () => {
    messages.clear();
    plans.clear();
    progress.clear();
  };
  if (input.afterSequence !== undefined)
    for (const row of input.messageOffsets ?? []) messages.set(row.id, row);

  function recordMessage(
    message: Pick<OrchestrationMessage, "id" | "turnId" | "streaming" | "text" | "role">,
    offset = 0,
  ) {
    if (message.role !== "assistant" || !message.streaming) {
      messages.delete(message.id);
      return;
    }
    if (messages.has(message.id) || messages.size < MAX_STREAMING_MESSAGES)
      messages.set(message.id, { turnId: message.turnId, offset: offset + message.text.length });
  }
  function recordPlan(plan: OrchestrationProposedPlan) {
    if (plan.implementedAt || plan.implementationThreadId || plan.planMarkdown.length > 131072)
      plans.delete(plan.id);
    else remember(plans, plan.id, plan);
  }
  function recordProgress(activity: OrchestrationThreadActivity) {
    if (
      (activity.kind === "task.progress" || input.acceptProviderProgressDeltas) &&
      progressText(activity)
    )
      remember(progress, activity.id, activity);
    else progress.delete(activity.id);
  }
  return (item: Item): Item => {
    if (item.kind === "snapshot") {
      clear();
      const { thread } = item.snapshot;
      for (const row of thread.messages) if (row.streaming) recordMessage(row);
      for (const row of thread.proposedPlans) recordPlan(row);
      for (const row of thread.activities) recordProgress(row);
    }
    if (item.kind !== "event") return item;
    const { event } = item;
    const { sequence, occurredAt } = event;
    switch (event.type) {
      case "thread.reverted":
      case "thread.deleted":
        clear();
        return item;
      case "thread.message-sent": {
        const p = event.payload;
        const previous = messages.get(p.messageId);
        recordMessage({ ...p, id: p.messageId }, previous?.offset);
        // Not Codex already records assistant chunks. Omit only the envelope
        // when the existing message supplies every other projected field.
        if (
          !previous ||
          p.role !== "assistant" ||
          previous.turnId !== p.turnId ||
          p.createdAt !== occurredAt ||
          p.updatedAt !== occurredAt ||
          (!p.streaming && p.text !== "") ||
          Object.keys(p).some((k) => !messageKeys.has(k))
        )
          return item;
        return {
          kind: "text-delta",
          target: "message",
          sequence,
          occurredAt,
          id: p.messageId,
          offset: previous.offset,
          chunk: p.text,
          ...(p.streaming ? {} : { done: true }),
        };
      }
      case "thread.proposed-plan-upserted": {
        const plan = event.payload.proposedPlan;
        const previous = plans.get(plan.id);
        recordPlan(plan);
        if (
          !previous ||
          previous.turnId !== plan.turnId ||
          previous.createdAt !== plan.createdAt ||
          plan.implementedAt ||
          plan.implementationThreadId
        )
          return item;
        const chunk = suffix(previous.planMarkdown, plan.planMarkdown);
        if (chunk === null) return item;
        return {
          kind: "text-delta",
          target: "plan",
          sequence,
          occurredAt,
          id: plan.id,
          offset: previous.planMarkdown.length,
          chunk,
          ...(plan.updatedAt === occurredAt ? {} : { updatedAt: plan.updatedAt }),
        };
      }
      case "thread.activity-appended": {
        const row = event.payload.activity;
        const previous = progress.get(row.id);
        recordProgress(row);
        if (
          !previous ||
          event.payload.mergeBack ||
          previous.kind !== row.kind ||
          previous.summary !== row.summary ||
          previous.tone !== row.tone ||
          previous.turnId !== row.turnId
        )
          return item;
        const before = progressText(previous);
        const after = progressText(row);
        if (!before || !after || !sameProgressFields(before.payload, after.payload)) return item;
        const chunk = suffix(before.text, after.text);
        if (chunk === null) return item;
        return {
          kind: "text-delta",
          target: "turn-item",
          sequence,
          occurredAt,
          id: row.id,
          offset: before.text.length,
          chunk,
          ...(row.createdAt === occurredAt ? {} : { createdAt: row.createdAt }),
          ...(row.sequence === undefined ? {} : { activitySequence: row.sequence }),
        };
      }
      default:
        return item;
    }
  };
}

const messageKeys = new Set([
  "messageId",
  "threadId",
  "turnId",
  "text",
  "role",
  "streaming",
  "createdAt",
  "updatedAt",
]);

export function withLiveTextDeltas<E, R>(
  stream: Stream.Stream<Item, E, R>,
  input: OrchestrationSubscribeThreadInput,
) {
  return input.acceptTextDeltas
    ? Stream.suspend(() => Stream.map(stream, makeTextEncoder(input)))
    : stream;
}
