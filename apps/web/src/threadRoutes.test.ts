import { describe, expect, it } from "vite-plus/test";
import { scopeThreadRef } from "@notcodex/client-runtime/environment";
import { ThreadId } from "@notcodex/contracts";
import { DraftId } from "./composerDraftStore";

import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteRenderState,
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
} from "./threadRoutes";

describe("threadRoutes", () => {
  it("builds canonical thread route params from a scoped ref", () => {
    const ref = scopeThreadRef("env-1" as never, ThreadId.make("thread-1"));

    expect(buildThreadRouteParams(ref)).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
    });
  });

  it("resolves a scoped ref only when both params are present", () => {
    expect(
      resolveThreadRouteRef({
        environmentId: "env-1",
        threadId: "thread-1",
      }),
    ).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
    });

    expect(resolveThreadRouteRef({ environmentId: "env-1" })).toBeNull();
    expect(resolveThreadRouteRef({ threadId: "thread-1" })).toBeNull();
  });

  it("builds canonical draft route params from a draft id", () => {
    expect(buildDraftThreadRouteParams(DraftId.make("draft-1"))).toEqual({
      draftId: "draft-1",
    });
  });

  it("resolves draft and server route targets", () => {
    expect(
      resolveThreadRouteTarget({
        environmentId: "env-1",
        threadId: "thread-1",
      }),
    ).toEqual({
      kind: "server",
      threadRef: {
        environmentId: "env-1",
        threadId: "thread-1",
      },
    });

    expect(
      resolveThreadRouteTarget({
        draftId: "draft-1",
      }),
    ).toEqual({
      kind: "draft",
      draftId: "draft-1",
    });
  });

  it("resolves the backing thread while a draft route is being promoted", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        environmentId: "env-1" as never,
        threadId: ThreadId.make("draft-thread"),
        promotedTo: scopeThreadRef("env-2" as never, ThreadId.make("server-thread")),
      }),
    ).toEqual({
      environmentId: "env-2",
      threadId: "server-thread",
    });
  });

  it("does not treat a draft's reserved thread ref as an active sidebar thread", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        environmentId: "env-1" as never,
        threadId: ThreadId.make("draft-thread"),
        promotedTo: null,
      }),
    ).toBeNull();
  });

  it("keeps shell-only server threads in the loading state", () => {
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "live",
        serverThreadShellExists: true,
        serverThreadDetailExists: false,
        serverThreadDetailDeleted: false,
        draftThreadExists: false,
      }),
    ).toBe("loading");
  });

  it("renders server details and local drafts when they are ready", () => {
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "live",
        serverThreadShellExists: true,
        serverThreadDetailExists: true,
        serverThreadDetailDeleted: false,
        draftThreadExists: false,
      }),
    ).toBe("ready");
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "live",
        serverThreadShellExists: false,
        serverThreadDetailExists: false,
        serverThreadDetailDeleted: false,
        draftThreadExists: true,
      }),
    ).toBe("ready");
  });

  it("distinguishes bootstrap loading from a missing thread", () => {
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "empty" as const,
        serverThreadShellExists: false,
        serverThreadDetailExists: false,
        serverThreadDetailDeleted: false,
        draftThreadExists: false,
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "live",
        serverThreadShellExists: false,
        serverThreadDetailExists: false,
        serverThreadDetailDeleted: false,
        draftThreadExists: false,
      }),
    ).toBe("missing");
  });

  it("redirects deleted shell-only threads", () => {
    expect(
      resolveThreadRouteRenderState({
        shellStatus: "live",
        serverThreadShellExists: true,
        serverThreadDetailExists: false,
        serverThreadDetailDeleted: true,
        draftThreadExists: false,
      }),
    ).toBe("missing");
  });
});

it("opens saved active conversations before the list loads and leaves archived and deleted entries hidden", () => {
  const input = {
    shellStatus: "empty" as const,
    serverThreadShellExists: false,
    serverThreadDetailExists: true,
    serverThreadDetailDeleted: false,
    draftThreadExists: false,
    serverThreadDetailArchived: false,
  };
  expect(resolveThreadRouteRenderState(input)).toBe("ready");
  const archived = { ...input, shellStatus: "live" as const, serverThreadDetailArchived: true };
  expect(resolveThreadRouteRenderState(archived)).toBe("missing");
  expect(resolveThreadRouteRenderState({ ...archived, draftThreadExists: true })).toBe("ready");
  expect(resolveThreadRouteRenderState({ ...archived, serverThreadShellExists: true })).toBe(
    "ready",
  );
  expect(resolveThreadRouteRenderState({ ...input, serverThreadDetailDeleted: true })).toBe(
    "loading",
  );
  expect(resolveThreadRouteRenderState({ ...input, serverThreadDetailArchived: true })).toBe(
    "loading",
  );
  expect(
    resolveThreadRouteRenderState({
      ...input,
      serverThreadDetailDeleted: true,
      shellStatus: "live",
    }),
  ).toBe("missing");
});

it.each(["cached", "synchronizing"] as const)(
  "waits for live thread membership during %s startup",
  (shellStatus) => {
    const state = {
      shellStatus,
      serverThreadShellExists: false,
      serverThreadDetailExists: false,
      serverThreadDetailDeleted: false,
      draftThreadExists: false,
    };
    expect(resolveThreadRouteRenderState(state)).toBe("loading");
    expect(resolveThreadRouteRenderState({ ...state, serverThreadDetailExists: true })).toBe(
      "ready",
    );
    expect(resolveThreadRouteRenderState({ ...state, draftThreadExists: true })).toBe("ready");
    expect(
      resolveThreadRouteRenderState({
        ...state,
        shellStatus: "live",
        serverThreadShellExists: true,
      }),
    ).toBe("loading");
    expect(resolveThreadRouteRenderState({ ...state, shellStatus: "live" })).toBe("missing");
  },
);
