import { assert, it } from "@effect/vitest";
import { MessageId, EventId } from "@notcodex/contracts";
import { historyChange, historyRows, historyWindow } from "./ThreadHistory.ts";
import { encodeOutputLine } from "./TaskProtocol.ts";

const item = {
  id: "message-answer",
  role: "assistant",
  text: "Ready",
  streaming: true,
  continued: false,
} as const;
const page = { kind: "history", hash: "a".repeat(43), items: [item], older: null } as const;

it("orders the public timeline without forwarding system messages or private payloads", () => {
  const message = {
    id: MessageId.make("one"),
    turnId: null,
    text: "Question",
    createdAt: "1",
    updatedAt: "1",
    streaming: false,
  };
  const activity = {
    id: EventId.make("tool"),
    turnId: null,
    createdAt: "2",
    tone: "tool",
    kind: "tool.completed",
    summary: "Ran test",
    payload: { args: "hidden" },
  } as const;
  const rows = historyRows({
    messages: [
      { ...message, role: "user" },
      { ...message, role: "system", text: "hidden" },
      { ...message, id: MessageId.make("two"), createdAt: "4", role: "assistant", text: "Answer" },
    ],
    activities: [activity, { ...activity, kind: "reasoning.delta", summary: "hidden" }],
    proposedPlans: [
      {
        id: "plan",
        turnId: null,
        planMarkdown: "Plan",
        createdAt: "3",
        updatedAt: "3",
        implementedAt: null,
        implementationThreadId: null,
      },
    ],
  });
  assert.deepStrictEqual(
    rows.map((row) => row.text),
    ["Question", "Ran test", "Plan", "Answer"],
  );
  const output = historyWindow(rows, {}, "older")!;
  assert.deepStrictEqual(output.older, { beforeCursor: "older" });
  assert.notInclude(encodeOutputLine({ ...page, ...output }), "hidden");
});

it("paginates large turns without losing text, duplicating items or splitting UTF-16", () => {
  const text = "start" + "🦊".repeat(32768) + "x";
  const rows = [{ ...item, text, at: "1" }];
  const newer = historyWindow(rows, { beforeCursor: "owner" }, "previous")!;
  assert.equal(newer.items[0]?.text.length, 65535);
  assert.isTrue(newer.items[0]?.continued);
  const older = historyWindow(rows, newer.older!, "previous")!;
  assert.equal(older.items[0]!.text + newer.items[0]!.text, text);
  assert.deepStrictEqual(older.older, { beforeCursor: "previous" });
  assert.isUndefined(historyWindow(rows, { beforeItem: { id: "missing", offset: 2 } }, null));
  assert.isUndefined(historyWindow(rows, { beforeItem: { id: item.id, offset: 6 } }, null));
  const many = Array.from({ length: 130 }, (_, i) => ({
    ...item,
    id: String(i),
    at: "1",
    text: "",
  }));
  const first = historyWindow(many, {}, null)!;
  assert.lengthOf(first.items, 128);
  assert.deepStrictEqual(
    historyWindow(many, first.older!, null)?.items.map((row) => row.id),
    ["0", "1"],
  );
});

it("confirms unchanged pages, sends one text suffix and replaces edits or different turns", () => {
  const hash = "b".repeat(43);
  assert.equal(historyChange(undefined, page, "other"), page);
  assert.deepStrictEqual(historyChange(undefined, page, page.hash), {
    kind: "history-current",
    hash: page.hash,
  });
  assert.isNull(historyChange(page, page));
  const next = { ...page, hash, items: [{ ...item, text: "Ready 🦊", streaming: false }] };
  assert.deepStrictEqual(historyChange(page, next), {
    kind: "history-append",
    previous: page.hash,
    hash,
    id: item.id,
    text: " 🦊",
    streaming: false,
  });
  assert.equal(historyChange(next, page), page);
  assert.equal(historyChange({ ...page, older: { beforeCursor: "before" } }, next), next);
  assert.equal(historyChange({ ...page, items: [] }, next), next);
});
