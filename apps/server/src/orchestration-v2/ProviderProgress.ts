import {
  EventId,
  type ThreadId,
  type TurnId,
  type OrchestrationThreadActivity,
} from "@notcodex/contracts";

// Keep previews separate from actionable proposals. Only the provider's public
// summary parts enter this buffer. Never retain raw notifications in timers.
const MAX_PREVIEW = 32_768;
const MAX_PARTS = 64;
const MAX_PENDING = 512;
type Kind = "plan.draft" | "reasoning.summary";
interface Row {
  id: EventId;
  kind: Kind;
  threadId: ThreadId;
  turnId: TurnId;
  createdAt: string;
  parts: Map<number, string>;
  size: number;
  scheduled: symbol | undefined;
  shown: string;
}
export interface ProgressTick {
  id: EventId;
  token: symbol;
  delay: number;
}

export function makeProviderProgress() {
  const rows = new Map<EventId, Row>();
  const key = (threadId: ThreadId, turnId: TurnId, itemId?: string) =>
    EventId.make("provider-progress:" + JSON.stringify([threadId, turnId, itemId ?? null]));
  const take = (row: Row, published = false): OrchestrationThreadActivity | undefined => {
    row.scheduled = undefined;
    const detail = published
      ? ""
      : Array.from(row.parts.keys())
          .sort((a, b) => a - b)
          .map((i) => row.parts.get(i))
          .join("\n\n");
    if (detail === row.shown) return;
    row.shown = detail;
    return {
      id: row.id,
      createdAt: row.createdAt,
      turnId: row.turnId,
      tone: "info",
      kind: published ? "plan.published" : row.kind,
      summary: published
        ? "Plan ready"
        : row.kind === "plan.draft"
          ? "Draft plan"
          : "Reasoning summary",
      payload: { detail },
    };
  };
  function getRow(
    id: EventId,
    threadId: ThreadId,
    turnId: TurnId,
    createdAt: string,
    itemId?: string,
  ) {
    let row = rows.get(id);
    if (!row) {
      if (rows.size >= MAX_PENDING) rows.delete(rows.keys().next().value!);
      row = {
        id,
        kind: itemId === undefined ? "plan.draft" : "reasoning.summary",
        threadId,
        turnId,
        createdAt,
        parts: new Map(),
        size: 0,
        scheduled: undefined,
        shown: "",
      };
      rows.set(id, row);
    }
    return row;
  }
  function append(
    threadId: ThreadId,
    turnId: TurnId,
    createdAt: string,
    delta: string,
    itemId?: string,
    index = 0,
  ): ProgressTick | undefined {
    if (!delta || !Number.isSafeInteger(index) || index < 0 || index >= MAX_PARTS) return;
    const id = key(threadId, turnId, itemId);
    const row = getRow(id, threadId, turnId, createdAt, itemId);
    const chunk = delta.slice(0, MAX_PREVIEW - row.size);
    if (!chunk) return;
    row.size += chunk.length;
    row.parts.set(index, (row.parts.get(index) ?? "") + chunk);
    if (row.scheduled) return;
    row.scheduled = Symbol();
    return { id, token: row.scheduled, delay: row.kind === "plan.draft" ? 400 : 50 };
  }
  function flush(tick: ProgressTick) {
    const row = rows.get(tick.id);
    if (row?.scheduled === tick.token) return take(row);
  }
  function complete(
    threadId: ThreadId,
    turnId: TurnId,
    createdAt: string,
    itemId?: string,
    summary?: readonly string[],
  ) {
    const id = key(threadId, turnId, itemId);
    const finalParts = summary?.slice(0, MAX_PARTS);
    const hasFinal = itemId !== undefined && finalParts?.some((part) => part.trim());
    const row = hasFinal ? getRow(id, threadId, turnId, createdAt, itemId) : rows.get(id);
    if (!row) return;
    rows.delete(id);
    if (hasFinal && finalParts) {
      row.parts.clear();
      let remaining = MAX_PREVIEW;
      for (const part of finalParts) {
        if (!remaining) break;
        const chunk = part.slice(0, remaining);
        row.parts.set(row.parts.size, chunk);
        remaining -= chunk.length;
      }
    }
    return take(row, itemId === undefined);
  }
  function finish(threadId: ThreadId, turnId?: TurnId) {
    const activities: OrchestrationThreadActivity[] = [];
    for (const row of rows.values()) {
      if (row.threadId !== threadId || (turnId !== undefined && row.turnId !== turnId)) continue;
      rows.delete(row.id);
      const activity = take(row);
      if (activity) activities.push(activity);
    }
    return activities;
  }
  return { append, flush, complete, finish };
}
