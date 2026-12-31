import { RunId, ProviderInstanceId, TurnId, ThreadId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  activeSteerTarget,
  moveWaitingRun,
  steerBlockReason,
  waitingTurnHint,
} from "./waitingRuns.ts";

it("steers only compatible messages on the current Codex session", () => {
  const instanceId = ProviderInstanceId.make("custom-codex");
  const settings = {
    interactionMode: "default",
    runtimeMode: "approval-required",
    modelSelection: { instanceId, model: "gpt-5" },
  } as const;
  const session = {
    threadId: ThreadId.make("test"),
    providerName: "codex",
    providerInstanceId: instanceId,
    status: "running",
    runtimeMode: settings.runtimeMode,
    activeTurnId: TurnId.make("live"),
    lastError: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as const;
  const thread = { ...settings, session };
  const codexSteerTarget = (
    target: Parameters<typeof activeSteerTarget>[0],
    send: Parameters<typeof activeSteerTarget>[1],
  ) => activeSteerTarget(target, send, { codexActiveSteering: true });
  const message = { ...settings, text: "also review this file" };
  const claude = { ...thread, session: { ...session, providerName: "claudeAgent" } };
  const capabilities = { claudeActiveSteering: true };
  expect(codexSteerTarget(claude, message)).toBeUndefined();
  expect(activeSteerTarget(claude, message, capabilities)).toBe("live");
  const changed = { ...message, modelSelection: { instanceId, model: "claude-opus-4-6" } };
  const liveModels = { ...capabilities, claudeSteerModelSelection: true };
  expect(activeSteerTarget(claude, changed, capabilities)).toBeUndefined();
  expect(activeSteerTarget(claude, changed, liveModels)).toBe("live");
  expect(
    activeSteerTarget(
      claude,
      {
        ...changed,
        modelSelection: { ...changed.modelSelection, instanceId: ProviderInstanceId.make("other") },
      },
      liveModels,
    ),
  ).toBeUndefined();
  expect(
    activeSteerTarget(claude, { ...message, text: "/src/project/file.ts" }, capabilities),
  ).toBe("live");
  for (const text of ["/review", " /plugin:skill", "use $review"])
    expect(
      activeSteerTarget(claude, { ...message, text, hasAttachments: true }, capabilities),
    ).toBeUndefined();
  expect(codexSteerTarget(thread, message)).toBe("live");
  expect(codexSteerTarget(thread, { ...message, text: "/tmp/src/index.ts needs a test" })).toBe(
    "live",
  );
  expect(codexSteerTarget(thread, { ...message, text: "/review", hasAttachments: true })).toBe(
    "live",
  );
  for (const text of ["$review this", "invoke $review", " /compact"])
    expect(codexSteerTarget(thread, { ...message, text })).toBeUndefined();
  expect(codexSteerTarget(thread, { ...message, interactionMode: "plan" })).toBeUndefined();
  expect(
    codexSteerTarget(thread, { ...message, modelSelection: { instanceId, model: "another" } }),
  ).toBeUndefined();
  expect(
    codexSteerTarget({ ...thread, session: { ...session, providerName: "claude" } }, message),
  ).toBeUndefined();
  expect(
    codexSteerTarget({ ...thread, session: { ...session, activeTurnId: null } }, message),
  ).toBeUndefined();
});

describe("moveWaitingRun", () => {
  const runs = ["a", "b", "c", "d"].map((id) => ({ runId: RunId.make(id) }));
  it("preserves every other run and leaves the input intact for every move", () => {
    for (const run of runs) {
      for (const before of [...runs, null]) {
        if (run === before) continue;
        const move = { runId: run.runId, beforeRunId: before?.runId ?? null };
        const result = moveWaitingRun(runs, move)!;
        expect(result.filter((r) => r !== run)).toEqual(runs.filter((r) => r !== run));
        expect(result.length).toBe(runs.length);
        expect(result.indexOf(run)).toBe(before ? result.indexOf(before) - 1 : result.length - 1);
        expect(moveWaitingRun(result, move)).toBe(result);
      }
    }
    expect(runs.map((r) => r.runId)).toEqual(["a", "b", "c", "d"]);
  });
  it("rejects missing, self and cross-thread destinations", () => {
    const a = RunId.make("a");
    const other = RunId.make("foreign");
    expect(moveWaitingRun(runs, { runId: a, beforeRunId: a })).toBeNull();
    expect(moveWaitingRun(runs, { runId: a, beforeRunId: other })).toBeNull();
    expect(moveWaitingRun(runs, { runId: other, beforeRunId: null })).toBeNull();
  });
});

it("names why a queued message waits for its own turn", () => {
  expect(steerBlockReason("codex", "also check the tests")).toBeNull();
  expect(steerBlockReason("codex", "use $review")).toBe("skill");
  expect(steerBlockReason("codex", "/compact")).toBe("command");
  expect(steerBlockReason("codex", "/compact", true)).toBeNull();
  expect(steerBlockReason("claudeAgent", "/compact", true)).toBe("command");
  expect(steerBlockReason("claudeAgent", "/src/file.ts needs a test")).toBeNull();
  expect(steerBlockReason("opencode", "hello")).toBe("provider");

  expect(waitingTurnHint("skill", 0)).toBe("Sends when this turn ends");
  expect(waitingTurnHint("command", 2)).toBe("Sends in its own turn");
  expect(waitingTurnHint("provider", 0)).toBeNull();
  expect(waitingTurnHint(null, 0)).toBeNull();
});
