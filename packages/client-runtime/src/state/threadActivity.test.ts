import { describe, expect, it } from "vite-plus/test";
import { userInputPlaceholder } from "./threadActivity.ts";
describe("pending question placeholder", () => {
  it.each(["web", "mobile"] as const)(
    "asks for a typed answer without choices on %s",
    (surface) => {
      expect(userInputPlaceholder([], surface)).toBe("Type your answer");
      expect(userInputPlaceholder(["A"], surface)).toBe(
        surface === "web"
          ? "Type your own answer, or leave this blank to use the selected option"
          : "Or type a custom answer",
      );
    },
  );
});
