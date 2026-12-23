import { expect, it } from "@effect/vitest";
import { codexSharingErrorMessage } from "./CodexSharingError.ts";

const code = "subscription_sharing_unsupported_capability";
const rejected = "subscription sharing supports text, image, and file input.";

it("uses structured rejection details from a Codex request", () => {
  expect(
    codexSharingErrorMessage("Request rejected", { error: { code, message: rejected } }),
  ).toContain("text, images, and files");
  expect(codexSharingErrorMessage(code, "tool 'namespace'")).toContain("tool namespace");
  expect(codexSharingErrorMessage("additional_tools", { code })).toContain("input item");
});

it("preserves unrelated provider errors and malformed details", () => {
  expect(codexSharingErrorMessage(rejected, "{broken")).toBe(rejected);
  expect(codexSharingErrorMessage(rejected, { code: "another_error" })).toBe(rejected);
  expect(codexSharingErrorMessage("Another capability", code)).toBe("Another capability");
});
