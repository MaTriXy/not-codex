import type { OrchestrationLatestTurn, TurnId } from "@notcodex/contracts";

type Latest = Pick<OrchestrationLatestTurn, "turnId" | "state">;

interface TurnFolds {
  readonly expandedTurnIds: ReadonlySet<TurnId>;
  readonly autoExpanded: TurnId | null;
}

export const initialTurnFolds: TurnFolds = { expandedTurnIds: new Set(), autoExpanded: null };

export function toggleTurnFold(current: TurnFolds, id: TurnId): TurnFolds {
  const expandedTurnIds = new Set(current.expandedTurnIds);
  if (!expandedTurnIds.delete(id)) expandedTurnIds.add(id);
  return {
    expandedTurnIds,
    autoExpanded: current.autoExpanded === id ? null : current.autoExpanded,
  };
}

// An interruption opens its turn temporarily. Leave the reader's own
// disclosures alone, including a turn they closed and reopened by hand.
export function updateTurnFolds(current: TurnFolds, previous: Latest, latest: Latest): TurnFolds {
  if (previous.turnId !== latest.turnId) {
    return current.autoExpanded === previous.turnId
      ? toggleTurnFold(current, previous.turnId)
      : current;
  }
  if (
    previous.state !== "running" ||
    latest.state !== "interrupted" ||
    current.expandedTurnIds.has(latest.turnId)
  )
    return current;
  return {
    expandedTurnIds: new Set(current.expandedTurnIds).add(latest.turnId),
    autoExpanded: latest.turnId,
  };
}
