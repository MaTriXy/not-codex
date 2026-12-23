import { describe, it, expect, vi } from "vite-plus/test";
import { parseSideChatCommand, quoteSideChatReply, sideChatAttempt } from "./sideChat";

describe("side chat commands", () => {
  it("recognizes only whole leading commands and preserves the question", () => {
    expect(parseSideChatCommand("  /side what changed?\nUse the diff. ")).toBe(
      "what changed?\nUse the diff.",
    );
    expect(parseSideChatCommand("/btw\ncheck")).toBe("check");
    expect(parseSideChatCommand("/side")).toBe("");
    for (const text of ["test /side", "/sides", "/btwfile", "//side"])
      expect(parseSideChatCommand(text)).toBeNull();
  });
  it("quotes a reply without turning its first line into a command", () => {
    expect(quoteSideChatReply("/plan\nanswer")).toBe("> /plan\n> answer");
  });
  it("reuses unconfirmed IDs after a reload and isolates parents and messages", async () => {
    const values = new Map<string, string>();
    const storage = () => ({
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => {
        values.delete(k);
      },
    });
    const request = { text: "unconfirmed question", attachments: ["file"] };
    const first = sideChatAttempt("parent-a", request, storage);
    vi.resetModules();
    const { sideChatAttempt: afterReload } = await import("./sideChat");
    const retry = afterReload("parent-a", request, storage);
    expect(retry.threadId).toBe(first.threadId);
    expect(retry.sendId).toBe(first.sendId);
    expect(JSON.stringify([...values])).not.toContain(request.text);
    expect(sideChatAttempt("parent-b", request, storage).threadId).not.toBe(first.threadId);
    expect(sideChatAttempt("parent-a", { ...request, attachments: [] }, storage).threadId).not.toBe(
      first.threadId,
    );
    retry.confirm();
    const next = afterReload("parent-a", request, storage);
    expect(next.threadId).not.toBe(first.threadId);
    first.confirm();
    expect(afterReload("parent-a", request, storage).threadId).toBe(next.threadId);
  });
});
