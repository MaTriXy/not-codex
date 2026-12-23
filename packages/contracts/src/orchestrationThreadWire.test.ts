import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  EventId,
  MessageId,
  RunId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  OrchestrationThreadStreamItem,
  OrchestrationThreadWireSnapshot,
  type OrchestrationThread,
  type OrchestrationThreadDetailSnapshot,
} from "./index.ts";

const THREAD_ID = ThreadId.make("thread-with-repeated-identifier");
const BASE_THREAD: OrchestrationThread = {
  id: THREAD_ID,
  projectId: ProjectId.make("project-1"),
  title: "Cached thread",
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
  },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: "main",
  worktreePath: null,
  latestTurn: null,
  createdAt: "2026-04-01T00:00:00.000Z",
  updatedAt: "2026-04-01T00:00:00.000Z",
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  deletedAt: null,
  messages: [],
  proposedPlans: [],
  activities: [],
  checkpoints: [],
  session: null,
};
const ACTIVE_THREAD: OrchestrationThread = {
  ...BASE_THREAD,
  latestTurn: {
    turnId: TurnId.make("turn-5f896a3e-7a92-40e4-8af0-7eaea407bc8e"),
    state: "running",
    requestedAt: "2026-04-01T00:01:00.000Z",
    startedAt: "2026-04-01T00:01:00.000Z",
    completedAt: null,
    assistantMessageId: null,
  },
  session: {
    threadId: THREAD_ID,
    status: "running",
    providerName: "codex",
    runtimeMode: "full-access",
    activeTurnId: TurnId.make("turn-5f896a3e-7a92-40e4-8af0-7eaea407bc8e"),
    lastError: null,
    updatedAt: "2026-04-01T00:01:00.000Z",
  },
};

const turnId = ACTIVE_THREAD.latestTurn!.turnId;
const messageId = MessageId.make("queued-message-identifier");
const snapshot = {
  snapshotSequence: 23,
  page: { beforeCursor: "untouched", hasMore: true, snapshotSequence: 23, threadSequence: 17 },
  thread: {
    ...ACTIVE_THREAD,
    pinnedAt: BASE_THREAD.createdAt,
    waitingRuns: [{ runId: RunId.make("queue-run-id"), messageId, queueHeld: true }],
    messages: [
      {
        id: messageId,
        role: "user",
        text: turnId,
        turnId: null,
        streaming: false,
        createdAt: BASE_THREAD.createdAt,
        updatedAt: BASE_THREAD.updatedAt,
      },
    ],
    activities: Array.from({ length: 100 }, (_, index) => ({
      id: EventId.make("event-" + index),
      tone: "tool" as const,
      kind: "tool.updated",
      summary: "Update",
      turnId,
      payload: { id: 0, turnId: 3, tool: { id: 19 }, ids: ["user-provided"] },
      createdAt: BASE_THREAD.createdAt,
    })),
  },
} satisfies OrchestrationThreadDetailSnapshot;

const encode = Schema.encodeSync(Schema.toCodecJson(OrchestrationThreadWireSnapshot));
const decode = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationThreadWireSnapshot));
const stream = Schema.toCodecJson(OrchestrationThreadStreamItem);
const stringify = Schema.encodeSync(Schema.UnknownFromJsonString);

describe("thread snapshot ID table", () => {
  it("preserves legacy payloads and omits empty tables", () => {
    expect(encode(snapshot)).toStrictEqual(snapshot);
    expect(decode(snapshot)).toStrictEqual(snapshot);
    const empty = { snapshotSequence: 0, thread: BASE_THREAD };
    expect(encode({ ...empty, idTable: true })).toStrictEqual(empty);
  });
  it("shares repeated IDs on history pages without touching numeric payload IDs or text", () => {
    const encoded = encode({ ...snapshot, idTable: true });
    expect(encoded).toHaveProperty("ids", expect.arrayContaining([THREAD_ID, turnId, messageId]));
    expect(encoded).not.toHaveProperty("idTable");
    expect(stringify(encoded).length).toBeLessThan(stringify(snapshot).length * 0.9);
    expect(decode(encoded)).toStrictEqual(snapshot);
    expect(decode(encoded)).toStrictEqual(snapshot);
    expect(snapshot.thread.activities[0]!.turnId).toBe(turnId);
  });
  it("applies the same table to WebSocket snapshots", () => {
    const item = { kind: "snapshot", snapshot } as const;
    const encoded = Schema.encodeSync(stream)({ ...item, idTable: true });
    expect(encoded).toHaveProperty("ids", expect.arrayContaining([turnId]));
    expect(Schema.decodeUnknownSync(stream)(encoded)).toStrictEqual(item);
  });
  it("rejects a reference missing from the table", () => {
    expect(() =>
      decode({
        ...snapshot,
        ids: [THREAD_ID],
        thread: { ...snapshot.thread, waitingRuns: [{ runId: 0, messageId: 1 }] },
      }),
    ).toThrow();
  });
});
