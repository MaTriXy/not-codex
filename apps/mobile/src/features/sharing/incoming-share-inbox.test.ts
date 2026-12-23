import { describe, expect, it, vi } from "@effect/vitest";
import type { SharePayload } from "expo-sharing";

import type { IncomingShareDraft } from "./incoming-share-model";
import { IncomingShareInbox, type IncomingShareInboxDependencies } from "./incoming-share-inbox";

const PAYLOAD: SharePayload = {
  shareType: "text",
  mimeType: "text/plain",
  value: "Fix this",
};

function draft(id: string, createdAt = "2026-07-16T08:00:00.000Z"): IncomingShareDraft {
  return {
    schemaVersion: 1,
    id,
    createdAt,
    text: PAYLOAD.value,
    attachments: [],
    warnings: [],
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function createHarness(overrides: Partial<IncomingShareInboxDependencies> = {}) {
  const persisted = new Map<string, IncomingShareDraft>();
  let payloads: ReadonlyArray<SharePayload> = [PAYLOAD];
  const dependencies: IncomingShareInboxDependencies = {
    loadDrafts: async () => [...persisted.values()],
    writeDraft: async (value) => {
      persisted.set(value.id, value);
    },
    removeDraft: async (shareId) => {
      persisted.delete(shareId);
    },
    getPayloads: () => payloads,
    clearPayloads: () => {
      payloads = [];
    },
    buildDraft: async ({ id, createdAt }) => ({
      draft: draft(id, createdAt),
      cleanup: async () => undefined,
    }),
    replayKeyForPayloads: async () => "replay-stable",
    nextShareId: () => "share-stable",
    now: () => "2026-07-16T08:00:00.000Z",
    ...overrides,
  };
  return {
    inbox: new IncomingShareInbox(dependencies),
    persisted,
    setPayloads: (next: ReadonlyArray<SharePayload>) => {
      payloads = next;
    },
  };
}

describe("IncomingShareInbox", () => {
  it("releases uncommitted copies but retains native inputs if admission fails", async () => {
    const cleanup = vi.fn(async () => {});
    const cleanupUncommitted = vi.fn(async () => {});
    const clearPayloads = vi.fn();
    const { inbox } = createHarness({
      buildDraft: async ({ id }) => ({ draft: draft(id), cleanup, cleanupUncommitted }),
      writeDraft: async () => {
        throw new Error("disk full");
      },
      clearPayloads,
    });
    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow("disk full");
    expect(cleanupUncommitted).toHaveBeenCalledOnce();
    expect(cleanup).not.toHaveBeenCalled();
    expect(clearPayloads).not.toHaveBeenCalled();
  });
  it("coalesces a replay of an already-persisted native handoff", async () => {
    const buildDraft = vi.fn(async ({ id, createdAt }) => ({
      draft: draft(id, createdAt),
      cleanup: async () => undefined,
    }));
    const cleanupReplayedPayloads = vi.fn(async () => undefined);
    const prepareReplayedPayloadCleanup = vi.fn(async () => cleanupReplayedPayloads);
    const { inbox, persisted } = createHarness({ buildDraft, prepareReplayedPayloadCleanup });
    persisted.set("share-stable", {
      ...draft("share-stable"),
      nativeReplayKey: "replay-stable",
    });

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect(buildDraft).not.toHaveBeenCalled();
    expect(prepareReplayedPayloadCleanup).toHaveBeenCalledWith([PAYLOAD]);
    expect(cleanupReplayedPayloads).toHaveBeenCalledOnce();
    expect(persisted.get("share-stable")?.nativeReplayKey).toBeUndefined();
  });

  it("captures replay cleanup paths before acknowledging the native payload", async () => {
    const events: string[] = [];
    const cleanup = vi.fn(async () => {
      events.push("cleanup");
    });
    const { inbox, persisted } = createHarness({
      prepareReplayedPayloadCleanup: async () => {
        events.push("prepare");
        return cleanup;
      },
      clearPayloads: () => {
        events.push("clear");
      },
    });
    persisted.set("share-stable", {
      ...draft("share-stable"),
      nativeReplayKey: "replay-stable",
    });

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect(events).toEqual(["prepare", "clear", "cleanup"]);
  });

  it("serializes concurrent refreshes so one native payload creates one inbox item", async () => {
    const building = deferred();
    const buildDraft = vi.fn(async ({ id, createdAt }) => {
      await building.promise;
      return { draft: draft(id, createdAt), cleanup: async () => undefined };
    });
    const { inbox } = createHarness({ buildDraft });

    const first = inbox.refresh({ ingestNative: true });
    const second = inbox.refresh({ ingestNative: true });
    building.resolve();

    await expect(Promise.all([first, second])).resolves.toEqual([
      [draft("share-stable")],
      [draft("share-stable")],
    ]);
    expect(buildDraft).toHaveBeenCalledTimes(1);
  });

  it("orders consumption after an in-flight refresh without restoring stale state", async () => {
    const building = deferred();
    const { inbox, persisted } = createHarness({
      buildDraft: async ({ id, createdAt }) => {
        await building.promise;
        return { draft: draft(id, createdAt), cleanup: async () => undefined };
      },
    });

    const refresh = inbox.refresh({ ingestNative: true });
    const consume = inbox.consume("share-stable");
    building.resolve();

    await expect(refresh).resolves.toEqual([draft("share-stable")]);
    await expect(consume).resolves.toEqual([]);
    expect([...persisted.values()]).toEqual([]);
  });

  it("consumes only the addressed share when another share has identical content", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-first", draft("share-first", "2026-07-16T07:59:00.000Z"));
    persisted.set("share-second", draft("share-second"));

    await expect(inbox.refresh({ ingestNative: false })).resolves.toEqual([
      draft("share-second"),
      draft("share-first", "2026-07-16T07:59:00.000Z"),
    ]);
    await expect(inbox.consume("share-second")).resolves.toEqual([
      draft("share-first", "2026-07-16T07:59:00.000Z"),
    ]);
    expect([...persisted.values()]).toEqual([draft("share-first", "2026-07-16T07:59:00.000Z")]);
  });

  it("durably discards a dismissed share and preserves the next queued item", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-newest", draft("share-newest"));
    persisted.set("share-older", draft("share-older", "2026-07-16T07:59:00.000Z"));

    await expect(inbox.discard("share-newest")).resolves.toEqual([
      draft("share-older", "2026-07-16T07:59:00.000Z"),
    ]);
    expect([...persisted.values()]).toEqual([draft("share-older", "2026-07-16T07:59:00.000Z")]);
  });

  it("keeps an unacknowledged newer share hidden after consuming an older item", async () => {
    const { inbox, persisted } = createHarness();
    const pending = {
      ...draft("share-pending"),
      nativeReplayKey: "replay-pending",
    };
    persisted.set("share-pending", pending);
    persisted.set("share-actionable", draft("share-actionable", "2026-07-16T07:59:00.000Z"));

    await expect(inbox.consume("share-actionable")).resolves.toEqual([]);
    expect([...persisted.values()]).toEqual([pending]);
  });

  it("does not perform a fallible storage refresh after committing consumption", async () => {
    const loadDrafts = vi
      .fn<() => Promise<ReadonlyArray<IncomingShareDraft>>>()
      .mockResolvedValueOnce([draft("share-stable")])
      .mockRejectedValue(new Error("transient filesystem read failure"));
    const removeDraft = vi.fn(async () => undefined);
    const { inbox } = createHarness({ loadDrafts, removeDraft });

    await expect(inbox.consume("share-stable")).resolves.toEqual([]);
    expect(removeDraft).toHaveBeenCalledWith("share-stable");
    expect(loadDrafts).toHaveBeenCalledTimes(1);
  });

  it("keeps content-identical shares addressable by their own ids", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-open-flow", draft("share-open-flow", "2026-07-16T07:59:00.000Z"));
    persisted.set("share-newer", draft("share-newer"));

    await expect(inbox.refresh({ ingestNative: false })).resolves.toEqual([
      draft("share-newer"),
      draft("share-open-flow", "2026-07-16T07:59:00.000Z"),
    ]);
  });

  it("creates a new occurrence when identical content is shared again after acknowledgement", async () => {
    let occurrence = 0;
    let timestamp = 0;
    const { inbox, persisted, setPayloads } = createHarness({
      nextShareId: () => `share-occurrence-${++occurrence}`,
      now: () => (timestamp++ === 0 ? "2026-07-16T07:59:00.000Z" : "2026-07-16T08:00:00.000Z"),
    });

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([
      draft("share-occurrence-1", "2026-07-16T07:59:00.000Z"),
    ]);
    setPayloads([PAYLOAD]);
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([
      draft("share-occurrence-2"),
      draft("share-occurrence-1", "2026-07-16T07:59:00.000Z"),
    ]);
    expect([...persisted.keys()].sort()).toEqual(["share-occurrence-1", "share-occurrence-2"]);
  });

  it("returns the authoritative retained snapshot after admitting a new share", async () => {
    const { inbox, persisted } = createHarness({
      writeDraft: async (value) => {
        persisted.set(value.id, value);
        if (value.nativeReplayKey === undefined) {
          persisted.delete("share-pruned");
        }
      },
    });
    persisted.set("share-pruned", draft("share-pruned", "2026-07-16T07:59:00.000Z"));

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect([...persisted.values()]).toEqual([draft("share-stable")]);
  });

  it("retains a replay key until a failed native acknowledgement can be retried", async () => {
    let shouldFailClear = true;
    const cleanup = vi.fn(async () => undefined);
    const buildDraft = vi.fn(async ({ id, createdAt }) => ({
      draft: draft(id, createdAt),
      cleanup,
    }));
    const { inbox, persisted } = createHarness({
      buildDraft,
      prepareReplayedPayloadCleanup: async () => cleanup,
      clearPayloads: () => {
        if (shouldFailClear) {
          shouldFailClear = false;
          throw new Error("native clear failed");
        }
      },
    });

    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([]);
    await expect(inbox.refresh({ ingestNative: false })).resolves.toEqual([]);
    expect(persisted.get("share-stable")).toEqual({
      ...draft("share-stable"),
      nativeReplayKey: "replay-stable",
    });
    expect(cleanup).not.toHaveBeenCalled();
    await expect(inbox.refresh({ ingestNative: true })).resolves.toEqual([draft("share-stable")]);
    expect(buildDraft).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(persisted.get("share-stable")?.nativeReplayKey).toBeUndefined();
  });

  it("does not acknowledge a supported payload when its durable write fails", async () => {
    const clearPayloads = vi.fn();
    const cleanup = vi.fn(async () => undefined);
    const { inbox } = createHarness({
      clearPayloads,
      buildDraft: async ({ id, createdAt }) => ({
        draft: draft(id, createdAt),
        cleanup,
      }),
      writeDraft: async () => {
        throw new Error("disk full");
      },
    });

    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow("disk full");
    expect(clearPayloads).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("keeps a native handoff retryable when payload resolution fails", async () => {
    const clearPayloads = vi.fn();
    const cleanupReplayedPayloads = vi.fn(async () => undefined);
    const prepareReplayedPayloadCleanup = vi.fn(async () => cleanupReplayedPayloads);
    const { inbox, persisted } = createHarness({
      clearPayloads,
      prepareReplayedPayloadCleanup,
      buildDraft: async () => {
        throw new Error("shared image metadata is temporarily unavailable");
      },
    });

    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow(
      "shared image metadata is temporarily unavailable",
    );
    expect(clearPayloads).not.toHaveBeenCalled();
    expect(prepareReplayedPayloadCleanup).not.toHaveBeenCalled();
    expect(cleanupReplayedPayloads).not.toHaveBeenCalled();
    expect([...persisted.values()]).toEqual([]);
  });

  it("keeps rejected image files until native acknowledgement succeeds", async () => {
    let shouldFailClear = true;
    const clearPayloads = vi.fn(() => {
      if (shouldFailClear) {
        throw new Error("native clear failed");
      }
    });
    const cleanup = vi.fn(async () => undefined);
    const { inbox } = createHarness({
      clearPayloads,
      buildDraft: async ({ id, createdAt }) => ({
        draft: {
          schemaVersion: 1,
          id,
          createdAt,
          text: "",
          attachments: [],
          warnings: ["The shared image is too large."],
        },
        cleanup,
      }),
    });

    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow(
      "The shared image is too large.",
    );
    expect(clearPayloads).toHaveBeenCalledOnce();
    expect(cleanup).not.toHaveBeenCalled();

    shouldFailClear = false;
    await expect(inbox.refresh({ ingestNative: true })).rejects.toThrow(
      "The shared image is too large.",
    );
    expect(clearPayloads).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("durably reserves a share for one project before draft import", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-stable", draft("share-stable"));
    const destination = { environmentId: "environment-1", projectId: "project-1" };

    await expect(inbox.reserve("share-stable", destination)).resolves.toEqual([
      { ...draft("share-stable"), destination },
    ]);
    expect(persisted.get("share-stable")?.destination).toEqual(destination);
    await expect(inbox.reserve("share-stable", destination)).resolves.toEqual([
      { ...draft("share-stable"), destination },
    ]);
  });

  it("rejects moving a reserved share to another project", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-stable", {
      ...draft("share-stable"),
      destination: { environmentId: "environment-1", projectId: "project-1" },
    });

    await expect(
      inbox.reserve("share-stable", {
        environmentId: "environment-1",
        projectId: "project-2",
      }),
    ).rejects.toThrow("already reserved");
    expect(persisted.get("share-stable")?.destination?.projectId).toBe("project-1");
  });

  it("conditionally releases a reservation when its project is unavailable", async () => {
    const { inbox, persisted } = createHarness();
    const destination = { environmentId: "environment-1", projectId: "project-1" };
    persisted.set("share-stable", { ...draft("share-stable"), destination });

    await expect(inbox.releaseReservation("share-stable", destination)).resolves.toEqual([
      draft("share-stable"),
    ]);
    expect(persisted.get("share-stable")?.destination).toBeUndefined();

    await expect(
      inbox.reserve("share-stable", {
        environmentId: "environment-2",
        projectId: "project-2",
      }),
    ).resolves.toEqual([
      {
        ...draft("share-stable"),
        destination: { environmentId: "environment-2", projectId: "project-2" },
      },
    ]);
  });

  it("does not release a reservation that changed concurrently", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-stable", {
      ...draft("share-stable"),
      destination: { environmentId: "environment-2", projectId: "project-2" },
    });

    await expect(
      inbox.releaseReservation("share-stable", {
        environmentId: "environment-1",
        projectId: "project-1",
      }),
    ).rejects.toThrow("reservation changed");
    expect(persisted.get("share-stable")?.destination?.projectId).toBe("project-2");
  });

  it("treats an already-removed share as an already-released reservation", async () => {
    const { inbox, persisted } = createHarness();
    persisted.set("share-other", draft("share-other"));

    await expect(
      inbox.releaseReservation("share-stable", {
        environmentId: "environment-1",
        projectId: "project-1",
      }),
    ).resolves.toEqual([draft("share-other")]);
    expect([...persisted.values()]).toEqual([draft("share-other")]);
  });
});
