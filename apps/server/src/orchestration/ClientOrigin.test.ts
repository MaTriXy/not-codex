import { expect, it } from "vite-plus/test";
import { clientCommandOptions } from "./ClientOrigin.ts";

it("allows legacy connections and ignores malformed attribution", () => {
  expect(clientCommandOptions(null)).toBeUndefined();
  expect(clientCommandOptions("phone", "a".repeat(65))).toBeUndefined();
  expect(clientCommandOptions("cli", "1\n2")).toEqual({ origin: { surface: "cli" } });
  expect(clientCommandOptions("web", " 1.2 ")).toEqual({
    origin: { surface: "web", appVersion: "1.2" },
  });
});
