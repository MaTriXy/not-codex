import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  applyLinkedView,
  linkedViewStep,
  linkedViewModel,
  applyLinkedTaskOutput,
  linkedOutputTarget,
  linkedOutputText,
} from "./orchestration.ts";

const initial = { kind: "snapshot", text: "One 🦊", status: "running", truncated: false } as const;
const append = {
  kind: "append",
  text: " two",
  offset: 6,
  status: "running",
  truncated: false,
} as const;
describe("linked task output", () => {
  it("applies UTF-16 offsets once and accepts an empty completion", () => {
    const value = applyLinkedTaskOutput(initial, append);
    expect(value?.text).toBe("One 🦊 two");
    expect(applyLinkedTaskOutput(value, append)).toBeNull();
    expect(
      applyLinkedTaskOutput(value, {
        ...append,
        offset: 10,
        text: "",
        status: "completed",
        truncated: true,
      }),
    ).toEqual({ ...value, status: "completed", truncated: true });
  });
  it("clears revoked or disconnected results and requires a new snapshot", () => {
    expect(applyLinkedTaskOutput(initial, { kind: "reconnecting" })).toBeUndefined();
    expect(applyLinkedTaskOutput(initial, { kind: "unavailable" })).toBeNull();
    expect(applyLinkedTaskOutput(null, append)).toBeNull();
    expect(applyLinkedTaskOutput(initial, { ...append, offset: 9 })).toBeNull();
    expect(applyLinkedTaskOutput(initial, { ...append, text: "x".repeat(32000) })).toBeNull();
    const restored = applyLinkedTaskOutput(initial, { ...initial, text: "restored" });
    expect(linkedOutputText(restored)).toBe("restored");
    expect(linkedOutputText(null)).toContain("unavailable");
  });
  it("uses the parent, link and child IDs and skips archived and local tasks", () => {
    const threadId = ThreadId.make("parent");
    const childThreadId = ThreadId.make("child");
    const environmentId = EnvironmentId.make("peer");
    const taskId = "remote-" + "b".repeat(64);
    const agent = {
      id: taskId,
      delegatedThreadId: childThreadId,
      delegatedEnvironmentId: environmentId,
    };
    expect(linkedOutputTarget(threadId, agent)).toEqual({
      threadId,
      childThreadId,
      taskId,
      environmentId,
    });
    expect(linkedOutputTarget(threadId, { ...agent, archived: true })).toBeNull();
    expect(
      linkedOutputTarget(threadId, { id: taskId, delegatedThreadId: childThreadId }),
    ).toBeNull();
  });
});

describe("linked thread history", () => {
  const item = {
    id: "answer",
    role: "assistant",
    text: "One",
    streaming: true,
    continued: false,
  } as const;
  const page = {
    kind: "history",
    hash: "a".repeat(43),
    items: [item],
    older: { beforeCursor: "previous" },
  } as const;
  const change = {
    kind: "history-append",
    previous: page.hash,
    hash: "b".repeat(43),
    id: "answer",
    text: " 🦊",
    streaming: false,
  } as const;
  it("restores only the verified page and discards revoked or invalid data", () => {
    const [hidden, rendered] = linkedViewStep(page, { kind: "reconnecting" });
    expect(rendered).toEqual([undefined]);
    expect(applyLinkedView(hidden, { kind: "history-current", hash: page.hash })).toBe(page);
    expect(applyLinkedView(hidden, { kind: "history-current", hash: "old" })).toBeNull();
    const [cleared] = linkedViewStep(hidden, { kind: "unavailable" });
    expect(cleared).toBeNull();
    expect(applyLinkedView(cleared, { kind: "history-current", hash: page.hash })).toBeNull();
    const next = applyLinkedView(page, change);
    expect(next).toEqual({
      ...page,
      hash: change.hash,
      items: [{ ...item, text: "One 🦊", streaming: false }],
    });
    expect(applyLinkedView(next, change)).toBeNull();
    expect(applyLinkedView(page, { ...change, id: "missing" })).toBeNull();
    expect(applyLinkedView(page, { ...change, text: "x".repeat(65536) })).toBeNull();
  });
  it("exposes history only with a grant and keeps page cursors separate from replies", () => {
    expect(linkedViewModel(initial, []).actions).toHaveLength(0);
    const granted = { ...initial, historyEnabled: true };
    const latest = linkedViewModel(granted, []).actions[0]!;
    expect(latest.cursors).toEqual([{}]);
    const older = linkedViewModel(page, latest.cursors).actions[1]!;
    expect(older.cursors).toEqual([{}, page.older]);
    const previous = linkedViewModel({ ...page, older: null }, older.cursors);
    expect(previous.actions).toEqual([
      { label: "Task reply", cursors: [] },
      { label: "Newer", cursors: [{}] },
    ]);
    expect(linkedViewModel(applyLinkedTaskOutput(granted, append), []).actions).toHaveLength(0);
    expect(linkedViewModel(null, older.cursors).items).toHaveLength(0);
  });
});
