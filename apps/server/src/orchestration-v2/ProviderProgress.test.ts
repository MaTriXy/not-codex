import { ThreadId, TurnId } from "@notcodex/contracts";
import { describe, it, expect } from "vite-plus/test";
import { makeProviderProgress } from "./ProviderProgress.ts";
const thread = ThreadId.make("thread"),
  turn = TurnId.make("turn"),
  now = "2026-01-01T00:00:00.000Z";
describe("provider previews", () => {
  it("invalidates queued ticks on exit even if identical IDs are reused", () => {
    const p = makeProviderProgress();
    const tick = p.append(thread, turn, now, "first", "item")!;
    expect(p.append(thread, turn, now, "!", "item")).toBeUndefined();
    expect(p.finish(thread)).toMatchObject([{ payload: { detail: "first!" } }]);
    const current = p.append(thread, turn, now, "second", "item")!;
    expect(p.flush(tick)).toBeUndefined();
    expect(p.flush(current)?.payload).toEqual({ detail: "second" });
    expect(p.complete(thread, turn, now, "item")).toBeUndefined();
  });
  it("keeps summary items independent and accepts a final-only summary", () => {
    const p = makeProviderProgress();
    const first = p.append(thread, turn, now, "First", "item")!;
    const second = p.complete(thread, turn, now, "other", ["Final"]);
    expect(second?.payload).toEqual({ detail: "Final" });
    expect(second?.id).not.toBe(first.id);
    expect(p.flush(first)?.payload).toEqual({ detail: "First" });
  });
  it("bounds previews and suppresses delayed drafts after publication", () => {
    const p = makeProviderProgress();
    const tick = p.append(thread, turn, now, "a".repeat(50000))!;
    expect(p.flush(tick)?.payload).toEqual({ detail: "a".repeat(32768) });
    expect(p.complete(thread, turn, now)?.kind).toBe("plan.published");
    expect(p.flush(tick)).toBeUndefined();
    expect(p.finish(thread)).toEqual([]);
  });
});
