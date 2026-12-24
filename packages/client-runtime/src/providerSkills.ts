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

function scoreProviderSkill(skill: ServerProviderSkill, query: string): number | null {
  query = query.normalize("NFC");
  const normalizedName = skill.name.normalize("NFC").toLowerCase();
  const normalizedLabel = formatProviderSkillDisplayName(skill).normalize("NFC").toLowerCase();
  const normalizedShortDescription = skill.shortDescription?.normalize("NFC").toLowerCase() ?? "";
  const normalizedDescription = skill.description?.normalize("NFC").toLowerCase() ?? "";
  const normalizedScope = skill.scope?.normalize("NFC").toLowerCase() ?? "";

  const scores = [
    scoreQueryMatch({
      value: normalizedName,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: normalizedLabel,
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    }),
    scoreQueryMatch({
      value: normalizedShortDescription,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: normalizedDescription,
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
    scoreQueryMatch({
      value: normalizedScope,
      query,
      exactBase: 40,
      prefixBase: 42,
      includesBase: 44,
    }),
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
