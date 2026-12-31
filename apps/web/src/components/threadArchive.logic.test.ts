import { scopedThreadKey, scopeThreadRef } from "@notcodex/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@notcodex/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/unstable/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  archiveBatchFailureMessage,
  archiveFamilyKeys,
  archiveThreadBatch,
} from "./threadArchive.logic";

const environmentId = EnvironmentId.make("env");
const key = (id: string) => scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(id)));
const thread = (id: string, parent?: string) => ({
  environmentId,
  id: ThreadId.make(id),
  ...(parent
    ? { sideChatOf: { threadId: ThreadId.make(parent), turnId: null, title: parent } }
    : undefined),
});

async function run(
  threads: ReturnType<typeof thread>[],
  options: { open?: string; running?: string[]; refused?: string[] } = {},
) {
  const sent: string[] = [];
  const result = await archiveThreadBatch({
    threads,
    openThreadKey: options.open ? key(options.open) : null,
    isRunning: (item) => options.running?.includes(item.id) ?? false,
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

  it("tries a running side chat, and children of a refused parent, by themselves", async () => {
    const running = await run([thread("parent"), thread("child", "parent")], {
      running: ["child"],
      refused: ["child"],
    });
    expect(running.sent).toEqual(["parent", "child"]);
    expect(running.result.failedCount).toBe(1);

    const refused = await run([thread("parent"), thread("child", "parent")], {
      refused: ["parent"],
    });
    expect(refused.sent).toEqual(["parent", "child"]);
    expect(refused.result.archivedKeys).toEqual(new Set([key("child")]));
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
    expect(archiveBatchFailureMessage(result)).toEqual({
      title: "Archived 1 of 3 threads",
      description: "2 couldn't be archived. a refused",
    });
    expect(archiveBatchFailureMessage((await run([thread("a")])).result)).toBeNull();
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
