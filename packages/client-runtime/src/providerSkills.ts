import { resolveDisabledSkills } from "@notcodex/shared/serverSettings";
import type {
  ServerProvider,
  ServerSettings,
  ProjectId,
  ThreadToolOverrides,
  ServerProviderSkill,
} from "@notcodex/contracts";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@notcodex/shared/searchRanking";

function titleCaseWords(value: string): string {
  const words: string[] = [];
  for (const segment of value.split(/[\s:_-]+/)) {
    if (segment.length === 0) continue;
    words.push(segment.charAt(0).toUpperCase() + segment.slice(1));
  }
  return words.join(" ");
}

function normalizePathSeparators(pathValue: string): string {
  return pathValue.replaceAll("\\", "/");
}

export function formatProviderSkillDisplayName(
  skill: Pick<ServerProviderSkill, "name" | "displayName">,
): string {
  const displayName = skill.displayName?.trim();
  if (displayName) {
    return displayName;
  }
  return titleCaseWords(skill.name);
}

export function formatProviderSkillInstallSource(
  skill: Pick<ServerProviderSkill, "path" | "scope">,
): string | null {
  const normalizedPath = normalizePathSeparators(skill.path);
  if (normalizedPath.includes("/.codex/plugins/") || normalizedPath.includes("/.agents/plugins/")) {
    return "App";
  }

  const normalizedScope = skill.scope?.trim().normalize("NFC").toLowerCase();
  if (normalizedScope === "system") {
    return "System";
  }
  if (
    normalizedScope === "project" ||
    normalizedScope === "workspace" ||
    normalizedScope === "local"
  ) {
    return "Project";
  }
  if (normalizedScope === "user" || normalizedScope === "personal") {
    return "Personal";
  }
  if (normalizedScope) {
    return titleCaseWords(normalizedScope);
  }

  return null;
}

// Name tiers are far apart, so position and length costs never lift a worse kind
// of match over a better one, and no description outranks a name.
const NAME_TIER = 10_000;
const FUZZY_NAME_SCORE = 4 * NAME_TIER;
const DESCRIPTION_SCORE = 5 * NAME_TIER;

/** Scores a command or skill name. The part after a plugin prefix counts as a name too. */
export function scoreCommandName(name: string, query: string): number | null {
  const score = (value: string) =>
    scoreQueryMatch({
      value,
      query,
      exactBase: 0,
      prefixBase: NAME_TIER,
      boundaryBase: 2 * NAME_TIER,
      includesBase: 3 * NAME_TIER,
      fuzzyBase: FUZZY_NAME_SCORE,
      boundaryMarkers: [" ", ":", "-", "_", "/"],
    });
  const full = score(name);
  const separator = name.lastIndexOf(":");
  const unprefixed = separator === -1 ? null : score(name.slice(separator + 1));
  if (unprefixed === null) return full;
  return full === null ? unprefixed + 1 : Math.min(full, unprefixed + 1);
}

/** Scores text about a command, always behind any name match. A lower rank wins ties. */
export function scoreCommandDescription(
  description: string,
  query: string,
  rank = 0,
): number | null {
  const base = DESCRIPTION_SCORE + rank * 10;
  return scoreQueryMatch({
    value: description,
    query,
    exactBase: base,
    prefixBase: base + 2,
    boundaryBase: base + 4,
    includesBase: base + 6,
  });
}

/** Whether the query appears in the name itself, not only as scattered letters. */
export const isDirectNameScore = (score: number) => score < FUZZY_NAME_SCORE;
export const isDescriptionScore = (score: number) => score >= DESCRIPTION_SCORE;

function scoreProviderSkill(skill: ServerProviderSkill, query: string): number | null {
  query = query.normalize("NFC");
  const normalizedName = skill.name.normalize("NFC").toLowerCase();
  const normalizedLabel = formatProviderSkillDisplayName(skill).normalize("NFC").toLowerCase();
  const normalizedShortDescription = skill.shortDescription?.normalize("NFC").toLowerCase() ?? "";
  const normalizedDescription = skill.description?.normalize("NFC").toLowerCase() ?? "";
  const normalizedScope = skill.scope?.normalize("NFC").toLowerCase() ?? "";

  const labelScore = scoreCommandName(normalizedLabel, query);
  const scores = [
    scoreCommandName(normalizedName, query),
    labelScore === null ? null : labelScore + 1,
    scoreCommandDescription(normalizedShortDescription, query),
    scoreCommandDescription(normalizedDescription, query, 1),
    scoreCommandDescription(normalizedScope, query, 2),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) {
    return null;
  }

  return Math.min(...scores);
}

/** The provider expands slash skills only at the start of the prompt. */
export function slashCommandSkills(
  skills: ReadonlyArray<ServerProviderSkill> | undefined,
  rangeStart: number,
) {
  return rangeStart === 0 ? (skills ?? []) : [];
}

export function searchProviderSkills(
  skills: ReadonlyArray<ServerProviderSkill>,
  query: string,
  limit = Number.POSITIVE_INFINITY,
): ServerProviderSkill[] {
  const enabledSkills = skills.filter((skill) => skill.enabled);
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\$+/ });

  if (!normalizedQuery) {
    return enabledSkills.slice(0, limit);
  }

  const ranked: Array<{
    item: ServerProviderSkill;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const skill of enabledSkills) {
    const score = scoreProviderSkill(skill, normalizedQuery);
    if (score === null) {
      continue;
    }

    insertRankedSearchResult(
      ranked,
      {
        item: skill,
        score,
        tieBreaker: `${formatProviderSkillDisplayName(skill).normalize("NFC").toLowerCase()}\u0000${skill.name}`,
      },
      limit,
    );
  }

  return ranked.map((entry) => entry.item);
}

export function slashSkillQuery(query: string): string {
  const normalized = query.toLowerCase();
  return normalized === "skill"
    ? ""
    : normalized.startsWith("skill:")
      ? normalized.slice("skill:".length)
      : normalized;
}

export function scoreSlashSkillQuery(skill: ServerProviderSkill, query: string): number | null {
  if (!skill.enabled) return null;
  const text = slashSkillQuery(query);
  return text ? scoreProviderSkill(skill, text) : 0;
}

// Filter suggestions only. Keep the provider snapshot intact for historical messages.
export function providerForSkillMenu(
  provider: ServerProvider | undefined,
  settings: Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides"> | undefined,
  projectId: ProjectId | null,
  overrides?: ThreadToolOverrides,
): ServerProvider | null {
  if (!provider || !settings) return provider ?? null;
  const hidden = new Set(
    resolveDisabledSkills(settings, projectId, overrides).map((name) => name.toLowerCase()),
  );
  if (!hidden.size) return provider;
  // Claude can advertise the same installed skill as a slash command.
  const aliases = new Set(
    provider.skills.map((skill) => skill.name.toLowerCase()).filter((name) => hidden.has(name)),
  );
  return {
    ...provider,
    slashCommands: provider.slashCommands.filter(
      (command) => !aliases.has(command.name.toLowerCase()),
    ),
    skills: provider.skills.filter((skill) => !hidden.has(skill.name.toLowerCase())),
  };
}
