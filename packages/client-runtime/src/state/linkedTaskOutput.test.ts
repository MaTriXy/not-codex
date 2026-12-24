import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { applyLinkedTaskOutput, linkedOutputTarget, linkedOutputText } from "./orchestration.ts";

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
