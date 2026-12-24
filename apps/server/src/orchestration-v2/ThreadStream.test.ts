import {
  EventId,
  MessageId,
  ThreadId,
  TurnId,
  OrchestrationThreadStreamItem,
  type OrchestrationEvent,
} from "@notcodex/contracts";
import { describe, it, expect } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { makeTextEncoder, withLiveTextDeltas } from "./ThreadStream.ts";

type Item = OrchestrationThreadStreamItem;
const threadId = ThreadId.make("thread");
const turnId = TurnId.make("turn");
const id = MessageId.make("answer");
const now = "2026-12-24T01:02:03.000Z";
const base = {
  eventId: EventId.make("evt"),
  sequence: 1,
  occurredAt: now,
  commandId: null,
  correlationId: null,
  causationEventId: null,
  metadata: {},
  aggregateKind: "thread",
  aggregateId: threadId,
} as const;
const message = (sequence: number, text: string, streaming = true): Item => ({
  kind: "event",
  event: {
    ...base,
    sequence,
    type: "thread.message-sent",
    payload: {
      role: "assistant",
      threadId,
      messageId: id,
      text,
      streaming,
      turnId,
      createdAt: now,
      updatedAt: now,
    },
  },
});
const plan = (planMarkdown: string, implementedAt: string | null = null): Item => ({
  kind: "event",
  event: {
    ...base,
    type: "thread.proposed-plan-upserted",
    payload: {
      threadId,
      proposedPlan: {
        id: "plan",
        planMarkdown,
        createdAt: now,
        updatedAt: now,
        turnId,
        implementedAt,
        implementationThreadId: null,
      },
    },
  },
});
const progress = (summary: string, status = "running"): Item => ({
  kind: "event",
  event: {
    ...base,
    type: "thread.activity-appended",
    payload: {
      threadId,
      activity: {
        id: EventId.make("progress"),
        turnId,
        tone: "info",
        kind: "task.progress",
        summary: "Review",
        payload: { taskId: "task", summary, detail: summary, status },
        sequence: 4,
        createdAt: now,
      },
    },
  },
});
const encode = Schema.encodeSync(OrchestrationThreadStreamItem);
const decode = Schema.decodeUnknownSync(OrchestrationThreadStreamItem);
const roundtrip = (item: Item) => decode(JSON.parse(JSON.stringify(encode(item))));
describe("V2 thread text deltas", () => {
  it.each(["plan.draft", "reasoning.summary"])(
    "only compacts %s for readers that support provider previews",
    (kind) => {
      const preview = (detail: string) => {
        const item = progress(detail);
        if (item.kind !== "event" || item.event.type !== "thread.activity-appended")
          throw Error("fixture");
        const { event } = item;
        return {
          kind: "event" as const,
          event: {
            ...event,
            payload: {
              ...event.payload,
              activity: { ...event.payload.activity, kind, payload: { detail } },
            },
          },
        };
      };
      const legacy = makeTextEncoder({ threadId, acceptTextDeltas: true });
      const current = makeTextEncoder({
        threadId,
        acceptTextDeltas: true,
        acceptProviderProgressDeltas: true,
      });
      for (const encoder of [legacy, current]) expect(encoder(preview("🦊")).kind).toBe("event");
      expect(legacy(preview("🦊!")).kind).toBe("event");
      expect(roundtrip(current(preview("🦊!")))).toMatchObject({
        kind: "text-delta",
        target: "turn-item",
        offset: 2,
        chunk: "!",
      });
      expect(current(preview("corrected")).kind).toBe("event");
    },
  );

  it("keeps a retry withdrawal in the full event and drops the previous offset", () => {
    const project = makeTextEncoder({ threadId });
    project(message(1, "Partial"));
    const done = message(2, "", false);
    if (done.kind !== "event" || done.event.type !== "thread.message-sent")
      throw new Error("Expected a message event");
    const withdrawal = {
      ...done,
      event: { ...done.event, payload: { ...done.event.payload, withdrawn: true as const } },
    };
    expect(roundtrip(project(withdrawal))).toMatchObject({
      kind: "event",
      event: { payload: { withdrawn: true } },
    });
    expect(project(message(3, "Fresh")).kind).toBe("event");
  });

  it("tracks UTF-16 offsets and empty completion without changing stored events", () => {
    const project = makeTextEncoder({ threadId });
    const first = message(1, "a🦊");
    expect(project(first)).toBe(first);
    const next = message(2, "א");
    expect(roundtrip(project(next))).toEqual({
      kind: "text-delta",
      target: "message",
      sequence: 2,
      occurredAt: now,
      chunk: "א",
      offset: 3,
      id,
    });
    expect(next).toEqual(message(2, "א"));
    expect(roundtrip(project(message(3, "", false)))).toMatchObject({
      done: true,
      offset: 4,
      chunk: "",
    });
    expect(project(message(4, "next")).kind).toBe("event");
  });

  it("seeds a resumed message, keeps replacement bodies and discards baselines on rollback", () => {
    const project = makeTextEncoder({
      threadId,
      afterSequence: 2,
      messageOffsets: [{ id, turnId, offset: 90 }],
    });
    expect(project(message(3, "+"))).toMatchObject({ offset: 90 });
    expect(project(message(4, "replacement", false)).kind).toBe("event");
    project(message(5, "again"));
    const event: OrchestrationEvent = {
      ...base,
      type: "thread.reverted",
      payload: { threadId, turnCount: 0 },
    };
    project({ kind: "event", event });
    expect(project(message(7, "after")).kind).toBe("event");
  });

  it("keeps changes to attachments and turn ownership in full events", () => {
    const project = makeTextEncoder({ threadId });
    const item = message(1, "ab");
    if (item.kind !== "event" || item.event.type !== "thread.message-sent") throw Error("fixture");
    const event = item.event;
    project(item);
    for (const payload of [
      { ...event.payload, attachments: [] },
      { ...event.payload, turnId: null },
      { ...event.payload, role: "user" as const },
    ]) {
      const full: Item = { kind: "event", event: { ...event, payload } };
      expect(project(full)).toBe(full);
    }
  });

  it("requires exact prefixes and unchanged plan and progress metadata", () => {
    const project = makeTextEncoder({ threadId });
    expect(project(plan("one")).kind).toBe("event");
    expect(roundtrip(project(plan("one two")))).toMatchObject({
      target: "plan",
      offset: 3,
      chunk: " two",
    });
    expect(project(plan("two three")).kind).toBe("event");
    expect(project(plan("two three four", now)).kind).toBe("event");
    expect(project(progress("a")).kind).toBe("event");
    expect(roundtrip(project(progress("ab")))).toMatchObject({
      target: "turn-item",
      activitySequence: 4,
      offset: 1,
      chunk: "b",
    });
    expect(project(progress("abc", "completed")).kind).toBe("event");
    expect(project(progress("edit")).kind).toBe("event");
  });

  it.effect("shares no state between subscribers and cuts serialized response bytes", () =>
    Effect.gen(function* () {
      const items = Array.from({ length: 256 }, (_, i) => message(i + 1, "text"));
      const source = Stream.fromIterable(items);
      expect(withLiveTextDeltas(source, { threadId })).toBe(source);
      const stream = withLiveTextDeltas(source, { threadId, acceptTextDeltas: true });
      const first = yield* Stream.runCollect(stream);
      const second = yield* Stream.runCollect(stream);
      expect(first).toEqual(second);
      expect(first[0]?.kind).toBe("event");
      expect(first[255]).toMatchObject({ kind: "text-delta", offset: 1020 });
      const bytes = (rows: readonly Item[]) =>
        Buffer.byteLength(JSON.stringify(rows.map((row) => encode(row))));
      expect(bytes(first)).toBeLessThan(bytes(items) * 0.45);
    }),
  );
});
