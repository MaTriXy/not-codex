import { LINKED_HISTORY_TEXT_LIMIT, LINKED_HISTORY_ITEM_LIMIT } from "@notcodex/contracts";
import type {
  LinkedHistoryCursor,
  LinkedHistoryItem,
  LinkedHistoryPage,
  LinkedTaskOutputEvent,
  OrchestrationThread,
} from "@notcodex/contracts";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";

type Row = Omit<LinkedHistoryItem, "continued"> & { at: string };

// Use the owner's existing turn windows. Serialize only the visible text fields,
// never raw activity payloads, attachment IDs, provider state or tool inputs.
export function historyRows(
  thread: Pick<OrchestrationThread, "messages" | "activities" | "proposedPlans">,
) {
  const rows: Row[] = [];
  for (const message of thread.messages) {
    if (message.role === "system") continue;
    const files = message.attachments?.map((file) => file.name) ?? [];
    rows.push({
      id: "message-" + message.id,
      role: message.role,
      at: message.createdAt,
      text: [message.text, ...files].filter(Boolean).join("\n"),
      streaming: message.streaming,
    });
  }
  for (const plan of thread.proposedPlans)
    rows.push({
      id: "plan-" + plan.id,
      role: "plan",
      text: plan.planMarkdown,
      at: plan.createdAt,
      streaming: false,
    });
  for (const activity of thread.activities) {
    if (activity.kind.startsWith("reasoning")) continue;
    rows.push({
      id: "activity-" + activity.id,
      role: "activity",
      text: activity.summary,
      at: activity.createdAt,
      streaming: false,
    });
  }
  return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

// An individual turn can exceed a page. Walk backwards by stable item ID and
// UTF-16 offset. Never silently skip text or divide a surrogate pair.
export function historyWindow(
  rows: readonly Row[],
  cursor: LinkedHistoryCursor,
  beforeCursor: string | null,
) {
  const marker = cursor.beforeItem;
  let index = marker ? rows.findIndex((row) => row.id === marker.id) : rows.length - 1;
  if (marker && (index < 0 || marker.offset > rows[index]!.text.length)) return;
  let remaining: number = LINKED_HISTORY_TEXT_LIMIT;
  const items: LinkedHistoryItem[] = [];
  let older: LinkedHistoryCursor | null = beforeCursor ? { beforeCursor } : null;
  let end = marker?.offset;
  if (end === 0) {
    index--;
    end = undefined;
  }
  for (; index >= 0; index--) {
    const row = rows[index]!;
    const stop = end ?? row.text.length;
    end = undefined;
    const atEnd = row.text.charCodeAt(stop);
    if (atEnd >= 0xdc00 && atEnd <= 0xdfff) return;
    let start = Math.max(0, stop - remaining);
    const unit = row.text.charCodeAt(start);
    if (unit >= 0xdc00 && unit <= 0xdfff) start++;
    if (start < stop || stop === 0) {
      items.push({
        id: row.id,
        role: row.role,
        text: row.text.slice(start, stop),
        streaming: row.streaming && stop === row.text.length,
        continued: start > 0 || stop !== row.text.length,
      });
      remaining -= stop - start;
    }
    if (start > 0 || items.length === LINKED_HISTORY_ITEM_LIMIT || remaining === 0) {
      if (start > 0 || index > 0) older = { ...cursor, beforeItem: { id: row.id, offset: start } };
      break;
    }
  }
  return { items: items.toReversed(), older };
}

export const historyPage = Effect.fn("Peer.historyPage")(function* (
  thread: Pick<OrchestrationThread, "messages" | "activities" | "proposedPlans">,
  cursor: LinkedHistoryCursor,
  beforeCursor: string | null,
  digest: (value: string) => Effect.Effect<string>,
) {
  const page = historyWindow(historyRows(thread), cursor, beforeCursor);
  if (!page) return;
  return {
    kind: "history",
    hash: yield* digest(serialize(page)),
    ...page,
  } satisfies LinkedHistoryPage;
});

function serialize(page: Pick<LinkedHistoryPage, "older" | "items">) {
  return JSON.stringify(page);
}

export function historyChange(
  previous: LinkedHistoryPage | undefined,
  next: LinkedHistoryPage,
  ifSnapshotMatches?: string,
): LinkedTaskOutputEvent | null {
  if (!previous)
    return next.hash === ifSnapshotMatches ? { kind: "history-current", hash: next.hash } : next;
  if (previous.hash === next.hash) return null;
  if (previous.items.length !== next.items.length || !Equal.equals(previous.older, next.older))
    return next;
  let changed: LinkedTaskOutputEvent | undefined;
  for (const [index, item] of next.items.entries()) {
    const old = previous.items[index]!;
    if (Equal.equals(old, item)) continue;
    if (
      changed ||
      item.id !== old.id ||
      item.role !== old.role ||
      item.continued !== old.continued ||
      !item.text.startsWith(old.text)
    )
      return next;
    changed = {
      kind: "history-append",
      previous: previous.hash,
      hash: next.hash,
      id: item.id,
      text: item.text.slice(old.text.length),
      streaming: item.streaming,
    };
  }
  return changed ?? next;
}
