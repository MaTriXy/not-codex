import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@notcodex/contracts";
import { nativeThreadIdForSession } from "./ProviderAttemptIdentity.ts";

const identity = (provider: string, resumeCursor: unknown) =>
  nativeThreadIdForSession({ provider: ProviderDriverKind.make(provider), resumeCursor });

it("extracts only the driver-specific native conversation id", () => {
  const cursor = { threadId: "thread", resume: "resume", sessionId: "session", token: "private" };
  assert.equal(identity("codex", cursor), "thread");
  assert.equal(identity("claudeAgent", cursor), "resume");
  assert.equal(identity("claudeAgent", { sessionId: "old" }), "old");
  for (const driver of ["cursor", "opencode", "grok", "pi"]) {
    assert.equal(identity(driver, cursor), "session");
  }
  assert.isUndefined(identity("custom", cursor));
});

it("omits app thread ids, secrets and malformed cursors", () => {
  assert.isUndefined(identity("claudeAgent", { threadId: "app-thread" }));
  for (const value of [
    null,
    undefined,
    "opaque",
    {},
    { token: "private" },
    { threadId: " " },
    { threadId: 123 },
  ]) {
    assert.isUndefined(identity("codex", value));
  }
});
