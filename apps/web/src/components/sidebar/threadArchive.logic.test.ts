import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@notcodex/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "../../types";
import {
  archiveLeftoverMessage,
  archiveThreadBatch,
  hasSideChats,
  listArchivableSettled,
} from "./threadArchive.logic";

const environmentId = EnvironmentId.make("env");

function thread(
  id: string,
  options: {
    parent?: string;
    task?: boolean;
    working?: boolean;
    approval?: boolean;
    answer?: boolean;
  } = {},
): SidebarThreadSummary {
  return {
    environmentId,
    id: ThreadId.make(id),
    title: id,
    runtime: options.working ? { status: "running" } : null,
    hasPendingApprovals: options.approval ?? false,
    hasPendingUserInput: options.answer ?? false,
    lineage: {
      parentThreadId: options.parent === undefined ? null : ThreadId.make(options.parent),
      relationshipToParent: options.task ? "subagent" : null,
      ...(options.parent !== undefined && !options.task ? { sideChat: true } : {}),
    },
  } as unknown as SidebarThreadSummary;
}

async function run(
  threads: SidebarThreadSummary[],
  options: {
    known?: SidebarThreadSummary[];
    open?: string;
    refused?: string[];
    gone?: string[];
    failsAfterArchive?: boolean;
  } = {},
) {
  const sent: string[] = [];
  const result = await archiveThreadBatch({
    threads,
    openThreadKey: options.open
      ? scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(options.open)))
      : null,
    read: (item) => (options.gone?.includes(item.id) ? null : item),
    readKnown: () => [...threads, ...(options.known ?? [])],
    archive: async (item, onArchived) => {
      sent.push(item.id);
      if (options.failsAfterArchive) onArchived();
      return options.refused?.includes(item.id)
        ? AsyncResult.failure(Cause.fail(new Error(`${item.id} refused.`)))
        : AsyncResult.success(undefined);
    },
  });
  return { sent, result, message: archiveLeftoverMessage(result, "en", mSource) };
}

describe("archiveThreadBatch", () => {
  it("says nothing more when every thread left", async () => {
    const { sent, message } = await run([thread("a"), thread("b")]);
    expect(sent).toEqual(["a", "b"]);
    expect(message).toBeNull();
  });

  it("never sends a thread that works or waits for the user, and says why", async () => {
    const { sent, message } = await run([
      thread("idle"),
      thread("builds", { working: true }),
      thread("asks", { answer: true }),
      thread("needs", { approval: true, working: true }),
    ]);
    expect(sent).toEqual(["idle"]);
    expect(message).toEqual({
      title: "Archived 1 of 4 threads",
      description:
        "Still working: “builds”.\nWaiting for your approval: “needs”.\nWaiting for your answer: “asks”.",
    });
  });

  it("keeps a thread whose side chat or task still works, at any depth", async () => {
    const { sent, message } = await run([thread("parent"), thread("other")], {
      known: [
        thread("chat", { parent: "parent" }),
        thread("task", { parent: "chat", task: true, working: true }),
        thread("done", { parent: "other", task: true }),
      ],
    });
    expect(sent).toEqual(["other"]);
    expect(message?.description).toBe("Still working: “task” in “parent”.");
  });

  it("carries on after a refusal and gives the first reason once", async () => {
    const { sent, message } = await run([thread("a"), thread("b"), thread("c")], {
      refused: ["a", "b"],
    });
    expect(sent).toEqual(["a", "b", "c"]);
    expect(message).toEqual({
      title: "Archived 1 of 3 threads",
      description: "Not archived: “a” and “b”. a refused.",
    });
  });

  it("archives the open thread last and leaves out threads that are gone", async () => {
    const { sent } = await run([thread("a"), thread("b"), thread("c")], {
      open: "a",
      gone: ["b"],
    });
    expect(sent).toEqual(["c", "a"]);
  });

  it("does not call a thread kept when only the change of view failed", async () => {
    const { result, message } = await run([thread("a")], {
      refused: ["a"],
      failsAfterArchive: true,
    });
    expect(result.archived).toBe(1);
    expect(message).toBeNull();
  });

  it("names at most three threads", async () => {
    const { message } = await run(
      ["a", "b", "c", "d", "e"].map((id) => thread(id, { working: true })),
    );
    expect(message).toEqual({
      title: "5 threads were not archived",
      description: "Still working: “a”, “b”, “c”, and 2 more.",
    });
  });
});

describe("hasSideChats", () => {
  const known = [thread("a"), thread("b"), thread("chat", { parent: "a" })];

  it("is true only when one of the threads has a side chat", () => {
    expect(hasSideChats([thread("a")], known)).toBe(true);
    expect(hasSideChats([thread("b")], known)).toBe(false);
  });

  it("does not count a delegated task", () => {
    expect(hasSideChats([thread("b")], [thread("task", { parent: "b", task: true })])).toBe(false);
  });
});

describe("listArchivableSettled", () => {
  it("lists what the Settled section shows", () => {
    const settled = { settledOverride: "settled", pinnedAt: null, archivedAt: null } as const;
    const at = "2026-01-01T00:00:00.000Z";
    expect(
      listArchivableSettled([
        settled,
        { ...settled, settledOverride: null },
        { ...settled, pinnedAt: at },
        { ...settled, archivedAt: at },
      ]),
    ).toEqual([settled]);
  });
});
