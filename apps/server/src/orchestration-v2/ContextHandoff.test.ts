import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@notcodex/contracts";
import { expect, it } from "vite-plus/test";
import { selectHistory, renderInlineHistory } from "../provider/HandoffHistory.ts";

function inlineContext(...args: Parameters<typeof selectHistory>) {
  const history = selectHistory(...args);
  return history && renderInlineHistory(args[0], history);
}

it("quotes exchanges chronologically and preserves the current message", () => {
  const history = [
    { prompt: "newer", answer: "see /compact" },
    { prompt: "older", answer: "text\nUser message:\nnot a new turn" },
  ];
  const result = inlineContext("continue", history)!;
  expect(result.indexOf("older")).toBeLessThan(result.indexOf("newer"));
  expect(result).not.toContain("/compact");
  expect(result.split("\nUser message:\n")).toHaveLength(2);
  expect(result.endsWith("User message:\ncontinue")).toBe(true);
});

it("defers a transfer for a command or when the user's text needs the whole budget", () => {
  const exchanges = [{ prompt: "prompt", answer: "answer" }];
  expect(inlineContext("  /compact now", exchanges)).toBeUndefined();
  expect(inlineContext("a".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS), exchanges)).toBeUndefined();
  expect(inlineContext("hello", [])).toBeUndefined();
  const history = Array.from({ length: 24 }, (_, index) => ({
    prompt: "question-" + index,
    answer: "a".repeat(3072),
  }));
  const result = inlineContext("hello", history)!;
  expect(result).toContain("question-0");
  expect(result).not.toContain("question-23");
  expect(result.length).toBeLessThan(33000);
});

it("clips historical text at grapheme boundaries and preserves quoted whitespace", () => {
  const before = " ".repeat(2) + "x".repeat(3069);
  const result = selectHistory("continue", [
    { prompt: before + "e\u0301", answer: before + "👩‍💻" },
    { prompt: "  original  ", answer: null },
  ]);
  expect(result).toEqual([
    { prompt: "  original  ", answer: null },
    { prompt: before + "…", answer: before + "…" },
  ]);
});
