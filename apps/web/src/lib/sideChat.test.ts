import { describe, it, expect, vi } from "vite-plus/test";
import { parseSideChatCommand, quoteSideChatReply, sideChatAttempt } from "./sideChat";

describe("side chat commands", () => {
  it("recognizes only whole leading commands and preserves the question", () => {
    expect(parseSideChatCommand("  /side what changed?\nUse the diff. ")).toBe(
      "what changed?\nUse the diff.",
    );
    expect(parseSideChatCommand("/btw\ncheck")).toBe("check");
    expect(parseSideChatCommand("/side")).toBe("");
    expect(parseSideChatCommand("/btw help", [{ name: "btw" }])).toBeNull();
    for (const text of ["test /side", "/sides", "/btwfile", "//side"])
      expect(parseSideChatCommand(text)).toBeNull();
  });
  it("quotes a reply without turning its first line into a command", () => {
    expect(quoteSideChatReply("/plan\nanswer")).toBe("> /plan\n> answer");
  });
  it("reuses only unsent forks and prevents concurrent sends with storage disabled", () => {
    const disabled = () => {
      throw new Error("disabled");
    };
    const first = sideChatAttempt("offline", "request", disabled);
    const second = sideChatAttempt("offline", "request", disabled);
    expect(second.threadId).toBe(first.threadId);
    expect(second.needsConfirmation).toBe(false);
    expect(first.markSending()).toBe(true);
    expect(second.markSending()).toBe(false);
    second.confirm();
    expect(sideChatAttempt("offline", "request", disabled).needsConfirmation).toBe(true);
    first.confirm();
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
    expect(first.needsConfirmation).toBe(false);
    expect(first.markSending()).toBe(true);
    expect(first.markSending()).toBe(false);
    vi.resetModules();
    const { sideChatAttempt: afterReload } = await import("./sideChat");
    // Pre-upgrade clients keyed a pending send by the full request.
    const stableRequest = [request.text, request.attachments];
    const retry = afterReload("parent-a", stableRequest, storage, request);
    expect(retry.needsConfirmation).toBe(true);
    expect(retry.markSending()).toBe(false);
    expect(retry.threadId).toBe(first.threadId);
    expect(retry.sendId).toBe(first.sendId);
    expect(JSON.stringify([...values])).not.toContain(request.text);
    expect(sideChatAttempt("parent-b", request, storage).threadId).not.toBe(first.threadId);
    expect(sideChatAttempt("parent-a", { ...request, attachments: [] }, storage).threadId).not.toBe(
      first.threadId,
    );
    retry.confirm();
    const next = afterReload("parent-a", stableRequest, storage, request);
    expect(next.threadId).not.toBe(first.threadId);
    first.confirm();
    expect(afterReload("parent-a", stableRequest, storage, request).threadId).toBe(next.threadId);
  });
});
