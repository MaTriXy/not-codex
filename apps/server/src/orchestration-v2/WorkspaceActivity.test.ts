import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";
import { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "@effect/vitest";
import {
  makeWorkspaceActivity,
  workspaceDirectoryStatus,
  workspaceIsMissing,
} from "./WorkspaceActivity.ts";

it.effect("excludes checkpoint work during a move and rejects old queue entries after commit", () =>
  Effect.gen(function* () {
    const activity = makeWorkspaceActivity();
    const id = ThreadId.make("thread");
    const reserve = () => activity.reserve(id, { sequence: 5 });
    const first = reserve()!;
    const second = reserve()!;
    first();
    expect((yield* Effect.flip(activity.move(id, Effect.void))).detail).toMatch(/checkpoint/);
    second();
    yield* activity.move(
      id,
      Effect.sync(() => {
        expect(reserve()).toBeNull();
        activity.moved(id, 5, "2026-01-01T00:00:00Z");
      }),
    );
    expect(reserve()).toBeNull();
    expect(activity.reserve(id, { createdAt: "2025-12-31T23:59:59Z" })).toBeNull();
    const release = activity.reserve(id, { sequence: 6 });
    expect(release).toBeTypeOf("function");
    release?.();
    activity.forget(id);
    expect(reserve()).toBeTypeOf("function");
  }),
);

it.effect("releases a failed move without retiring queued work", () =>
  Effect.gen(function* () {
    const activity = makeWorkspaceActivity();
    const id = ThreadId.make("thread");
    expect(yield* Effect.flip(activity.move(id, Effect.fail("write" as const)))).toContain("write");
    expect(activity.reserve(id, { sequence: 1 })).toBeTypeOf("function");
  }),
);

it.effect("does not treat a denied or stalled stat as a missing workspace", () =>
  Effect.gen(function* () {
    const denied = FileSystem.makeNoop({
      stat: (path) =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "stat",
            pathOrDescriptor: path,
            description: "Access denied",
          }),
        ),
    });
    expect(yield* workspaceDirectoryStatus(denied, "/unreadable")).toBe("unknown");
    expect(yield* workspaceIsMissing(denied, "/unreadable")).toBe(false);
    const stalled = FileSystem.makeNoop({ stat: () => Effect.never });
    const check = yield* Effect.forkChild(workspaceDirectoryStatus(stalled, "/stalled"));
    yield* TestClock.adjust("3 seconds");
    expect(yield* Fiber.join(check)).toBe("unknown");
  }),
);
