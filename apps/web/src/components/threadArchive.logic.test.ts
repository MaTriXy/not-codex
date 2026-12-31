import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ThreadId, TurnId } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "../types";
import {
  archiveFamilyKeys,
  archiveLeftoverMessage,
  archiveThreadBatch,
  isAgentBusy,
  withKeptSideChats,
} from "./threadArchive.logic";

type Session = NonNullable<SidebarThreadSummary["session"]>;
const session = (status: Session["status"], turnId: string | null = null) =>
  ({ status, activeTurnId: turnId === null ? null : TurnId.make(turnId) }) as Session;

const environmentId = EnvironmentId.make("env");
const key = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
const thread = (id: string, parent?: string) => ({
  environmentId,
  id: ThreadId.make(id),
  title: id,
  session: null as SidebarThreadSummary["session"],
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  ...(parent
    ? { sideChatOf: { threadId: ThreadId.make(parent), turnId: null, title: parent } }
    : undefined),
});

async function run(
  threads: ReturnType<typeof thread>[],
  options: { open?: string; busy?: string[]; refused?: string[] } = {},
) {
  const sent: string[] = [];
  const result = await archiveThreadBatch({
    threads,
    openThreadKey: options.open ? key(options.open) : null,
    isBusy: (item) => options.busy?.includes(item.id) ?? false,
    archive: async (item) => {
      sent.push(item.id);
      return options.refused?.includes(item.id)
        ? AsyncResult.failure(Cause.fail(new Error(`${item.id} refused`)))
        : AsyncResult.success(undefined);
    },
  });
  return { sent, result };
}

describe("archiveThreadBatch", () => {
  it("does not send idle side chats again after their parent", async () => {
    const { sent, result } = await run([thread("child", "parent"), thread("parent")]);
    expect(sent).toEqual(["parent"]);
    expect(result.archivedKeys).toEqual(new Set([key("parent"), key("child")]));
  });

  it("never sends a busy thread, whose agent the archive would stop", async () => {
    const { sent, result } = await run([thread("a"), thread("busy")], { busy: ["busy"] });
    expect(sent).toEqual(["a"]);
    expect(result.kept.map((item) => item.id)).toEqual(["busy"]);
    expect(result.failed).toEqual([]);

    // Also not on behalf of a parent that the server refused.
    const refused = await run([thread("p"), thread("child", "p"), thread("idle", "p")], {
      refused: ["p"],
      busy: ["child"],
    });
    expect(refused.sent).toEqual(["p", "idle"]);
    expect(refused.result.archivedKeys).toEqual(new Set([key("idle")]));
  });

  it("sends a side chat's own side chat, which the server does not take along", async () => {
    const { sent } = await run([thread("p"), thread("child", "p"), thread("nested", "child")]);
    expect(sent).toEqual(["p", "nested"]);
  });

  it("carries on after a failure and reports the count and reason once", async () => {
    const { sent, result } = await run([thread("a"), thread("b"), thread("c")], {
      refused: ["a", "b"],
    });
    expect(sent).toEqual(["a", "b", "c"]);
    expect(archiveLeftoverMessage(result)).toEqual({
      title: "Archived 1 of 3 threads",
      description: "Not archived: “a”, “b”. a refused",
    });
    expect(archiveLeftoverMessage((await run([thread("a")])).result)).toBeNull();
  });

  it("archives the open thread, or the parent of the open side chat, last", async () => {
    expect((await run([thread("a"), thread("b"), thread("c")], { open: "a" })).sent).toEqual([
      "b",
      "c",
      "a",
    ]);
    expect(
      (await run([thread("p"), thread("child", "p"), thread("b")], { open: "child" })).sent,
    ).toEqual(["b", "p"]);
  });
});

it("counts side chats as leaving with their parent", () => {
  expect(
    archiveFamilyKeys([thread("p")], [thread("p"), thread("child", "p"), thread("other", "q")]),
  ).toEqual(new Set([key("p"), key("child")]));
});

it("treats a starting agent as busy before it has a turn", () => {
  expect(isAgentBusy({ session: session("starting") })).toBe(true);
  expect(isAgentBusy({ session: session("running", "turn") })).toBe(true);
  expect(isAgentBusy({ session: session("ready") })).toBe(false);
  expect(isAgentBusy({ session: null })).toBe(false);
});

describe("withKeptSideChats", () => {
  type Item = ReturnType<typeof thread>;
  /** Archives `parent` while the server leaves `stays` listed. */
  async function archiveParent(known: Item[], targets: Item[], stays: string[], late = false) {
    const listed = new Map(known.map((item) => [item.id as string, item]));
    const listeners = new Set<() => void>();
    const leave = () => {
      for (const id of listed.keys()) if (!stays.includes(id)) listed.delete(id);
      for (const listener of listeners) listener();
    };
    const { result: batch } = await run(targets);
    if (late) setTimeout(leave, 5);
    else leave();
    const result = await withKeptSideChats(batch, {
      known,
      read: (item) => listed.get(item.id) ?? null,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      timeoutMs: 50,
    });
    expect(listeners.size).toBe(0);
    return result;
  }

  it("names busy side chats that were not in the batch, with the reason", async () => {
    const parent = thread("parent");
    const known = [
      parent,
      { ...thread("builds", "parent"), session: session("running", "turn") },
      { ...thread("starts", "parent"), session: session("starting") },
      { ...thread("asks", "parent"), hasPendingUserInput: true },
      { ...thread("needs", "parent"), hasPendingApprovals: true },
      thread("idle", "parent"),
      { ...thread("other"), session: session("running", "turn") },
    ];
    const stays = ["builds", "starts", "asks", "needs", "other"];
    const result = await archiveParent(known, [parent], stays);
    expect(archiveLeftoverMessage(result)).toEqual({
      title: "Archived 1 of 5 threads",
      description:
        "Still working: “builds”, “starts”. Waiting for your approval: “needs”. Waiting for your answer: “asks”.",
    });
  });

  it("waits for idle side chats to leave before it says anything", async () => {
    const targets = [thread("parent"), thread("idle", "parent")];
    const result = await archiveParent(targets, targets, [], true);
    expect(result.archivedKeys).toEqual(new Set([key("parent"), key("idle")]));
    expect(archiveLeftoverMessage(result)).toBeNull();
  });

  it("reports a side chat the server kept for work this client cannot see", async () => {
    const targets = [thread("parent"), thread("queued", "parent")];
    const result = await archiveParent(targets, targets, ["queued"]);
    expect(result.archivedKeys).toEqual(new Set([key("parent")]));
    expect(result.kept.map((item) => item.id)).toEqual(["queued"]);
  });

  it("claims nothing while this client has not heard of the archive at all", async () => {
    const targets = [thread("parent"), thread("idle", "parent")];
    const result = await archiveParent(targets, targets, ["parent", "idle"]);
    expect(archiveLeftoverMessage(result)).toBeNull();
  });
});

it("names at most three threads", () => {
  const kept = ["a", "b", "c", "d", "e"].map((id) => thread(id));
  expect(
    archiveLeftoverMessage({ archivedKeys: new Set(), kept, failed: [], firstError: null }),
  ).toEqual({
    title: "Failed to archive 5 threads",
    description: "Still working: “a”, “b”, “c” and 2 more.",
  });
});
