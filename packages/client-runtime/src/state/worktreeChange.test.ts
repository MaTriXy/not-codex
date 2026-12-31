import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { squashAtomCommandFailure } from "./runtime.ts";
import {
  isWorktreeChangeBlocked,
  prepareWorktreeChange,
  WORKTREE_CHANGE_BLOCKED_REASON,
} from "./worktreeChange.ts";

type Session = Parameters<typeof prepareWorktreeChange>[0]["session"];
const running = { status: "running" } satisfies Session;
const starting = { status: "starting" } satisfies Session;
const ready = { status: "ready" } satisfies Session;
const failed = { status: "error" } satisfies Session;
const stopped = { status: "stopped" } satisfies Session;

describe("isWorktreeChangeBlocked", () => {
  it("blocks only a different folder during a turn", () => {
    const paths = { currentWorktreePath: "/a", nextWorktreePath: null };
    expect(isWorktreeChangeBlocked({ session: running, ...paths })).toBe(true);
    expect(isWorktreeChangeBlocked({ session: starting, ...paths })).toBe(true);
    expect(isWorktreeChangeBlocked({ session: ready, ...paths })).toBe(false);
    expect(isWorktreeChangeBlocked({ session: failed, ...paths })).toBe(false);
    expect(isWorktreeChangeBlocked({ session: null, ...paths })).toBe(false);
    expect(
      isWorktreeChangeBlocked({
        session: running,
        currentWorktreePath: "/a",
        nextWorktreePath: "/a",
      }),
    ).toBe(false);
  });
});

describe("prepareWorktreeChange", () => {
  it("refuses a running turn without stopping it", async () => {
    const stopSession = vi.fn();
    const result = await prepareWorktreeChange({ session: running, stopSession });
    expect(stopSession).not.toHaveBeenCalled();
    if (result._tag !== "Failure") throw new Error("Expected a failure");
    expect(squashAtomCommandFailure(result)).toEqual(new Error(WORKTREE_CHANGE_BLOCKED_REASON));
  });

  it("reports a failed stop", async () => {
    const error = new Error("offline");
    const result = await prepareWorktreeChange({
      session: ready,
      stopSession: async () => AsyncResult.failure(Cause.fail(error)),
    });
    if (result._tag !== "Failure") throw new Error("Expected a failure");
    expect(squashAtomCommandFailure(result)).toBe(error);
  });

  it("stops an idle or failed session and skips an absent or stopped one", async () => {
    const stopSession = vi.fn(async () => AsyncResult.success(undefined));
    for (const session of [ready, failed, null, stopped]) {
      expect((await prepareWorktreeChange({ session, stopSession }))._tag).toBe("Success");
    }
    expect(stopSession).toHaveBeenCalledTimes(2);
  });
});
