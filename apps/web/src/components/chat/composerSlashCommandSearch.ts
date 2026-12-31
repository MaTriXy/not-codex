import { insertRankedSearchResult, normalizeSearchQuery } from "@notcodex/shared/searchRanking";

import type { ComposerCommandItem } from "./ComposerCommandMenu";
import {
  isDescriptionScore,
  isDirectNameScore,
  scoreCommandDescription,
  scoreCommandName,
  scoreSlashSkillQuery,
} from "@notcodex/client-runtime/providerSkills";

type SlashSearchItem = Extract<
  ComposerCommandItem,
  { type: "slash-command" | "provider-slash-command" | "skill" }
>;

function scoreSlashCommandItem(item: SlashSearchItem, query: string): number | null {
  if (item.type === "skill") {
    return scoreSlashSkillQuery(item.skill, query);
  }

  const primaryValue =
    item.type === "slash-command" ? item.command.toLowerCase() : item.command.name.toLowerCase();
  return (
    scoreCommandName(primaryValue, query) ??
    scoreCommandDescription(item.description.toLowerCase(), query)
  );
}

export function searchSlashCommandItems(
  items: ReadonlyArray<SlashSearchItem>,
  query: string,
): SlashSearchItem[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) {
    return [...items];
  }

  const ranked: Array<{
    item: SlashSearchItem;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const item of items) {
    const score = scoreSlashCommandItem(item, normalizedQuery);
    if (score === null) {
      continue;
    }

    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker:
          item.type === "slash-command"
            ? `0\u0000${item.command}`
            : item.type === "provider-slash-command"
              ? `1\u0000${item.command.name}\u0000${item.provider}`
              : `2\u0000${item.skill.name}\u0000${item.provider}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  // A description only explains a result when no name contains the query.
  const best = ranked[0];
  const results =
    best && isDirectNameScore(best.score)
      ? ranked.filter((entry) => !isDescriptionScore(entry.score))
      : ranked;
  return results.map((entry) => entry.item);
}
