import { RuntimeItemId } from "@notcodex/contracts";

// A disconnected stream may retry under a new item ID without a retry notice.
// Track IDs only. Completed items, async messages and items in the final turn
// snapshot are independent replies and must survive the retry.
export function makeCodexReplyAttempts() {
  const turns = new Map<string, { drafts: Set<string>; asyncIds: Set<string>; latest?: string }>();
  const forTurn = (turn: string) => {
    let state = turns.get(turn);
    if (!state) {
      if (turns.size >= 128) {
        const oldest = turns.keys().next().value;
        if (oldest !== undefined) turns.delete(oldest);
      }
      state = { drafts: new Set(), asyncIds: new Set() };
      turns.set(turn, state);
    }
    return state;
  };
  return {
    delta(turn: string, id: string, text: string) {
      const state = forTurn(turn);
      if (state.asyncIds.has(id)) return;
      state.drafts.add(id);
      if (text.trim()) state.latest = id;
    },
    asyncItem(turn: string, id: string) {
      forTurn(turn).asyncIds.add(id);
    },
    completed(
      turn: string,
      item: {
        readonly id: string;
        readonly text: string;
        readonly delivery?: string | null | undefined;
      },
    ) {
      const state = forTurn(turn);
      const { id, text } = item;
      const correcting = state.drafts.size > 1 && state.drafts.has(id) && state.latest !== id;
      state.drafts.delete(id);
      if (item.delivery === "async" || state.asyncIds.has(id)) {
        if (state.latest === id) delete state.latest;
        return;
      }
      if (text.trim()) {
        state.latest = id;
        if (correcting) return text;
      }
      return;
    },
    pause(turn: string) {
      // Ingestion seals this segment for an approval or a question. A later
      // draft must never remove the already displayed pre-request text.
      turns.delete(turn);
    },
    finish(turn: string, reported: readonly string[]) {
      const state = turns.get(turn);
      turns.delete(turn);
      if (!state?.latest || !state.drafts.size) return {};
      const keep = new Set([...reported, state.latest]);
      const supersededAssistantItemIds = Array.from(state.drafts)
        .filter((id) => !keep.has(id))
        .map((id) => RuntimeItemId.make(id));
      return supersededAssistantItemIds.length ? { supersededAssistantItemIds } : {};
    },
  };
}
