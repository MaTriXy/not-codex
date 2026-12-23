import {
  searchProviderSkills,
  slashSkillQuery,
  slashCommandSkills,
} from "@notcodex/client-runtime/providerSkills";
import type { ServerProvider } from "@notcodex/contracts";
import type { ComposerCommandItem } from "./ComposerCommandPopover";

export function buildSlashCommandItems(
  query: string,
  selectedProviderStatus: Pick<ServerProvider, "driver" | "slashCommands" | "skills"> | null,
  hasThread: boolean,
  canChangeMode: boolean,
  rangeStart = 0,
): ComposerCommandItem[] {
  const q = query.toLowerCase();
  const allBuiltIn = [
    {
      id: "cmd:model",
      type: "slash-command" as const,
      command: "model",
      label: "/model",
      description: "Switch model",
    },
    {
      id: "cmd:plan",
      type: "slash-command" as const,
      command: "plan",
      label: "/plan",
      description: "Switch to plan mode",
    },
    {
      id: "cmd:default",
      type: "slash-command" as const,
      command: "default",
      label: "/default",
      description: "Switch to default mode",
    },
  ];
  const builtIn = allBuiltIn.filter(
    (item) => item.command.includes(q) && (item.command === "model" || canChangeMode),
  );

  const providerCommands: ComposerCommandItem[] = [];
  for (const command of selectedProviderStatus?.slashCommands ?? []) {
    if (!command.name.toLowerCase().includes(q)) continue;
    // Codex feedback uploads an existing thread's session and logs.
    if (!hasThread && selectedProviderStatus?.driver === "codex" && command.name === "feedback") {
      continue;
    }
    providerCommands.push({
      id: `pcmd:${command.name}`,
      type: "provider-slash-command",
      command,
      label: `/${command.name}`,
      description: command.description ?? "",
    });
  }

  const skillItems = searchProviderSkills(
    slashCommandSkills(selectedProviderStatus?.skills, rangeStart),
    slashSkillQuery(q),
  ).map((skill) => ({
    id: `skill:${skill.name}`,
    type: "skill" as const,
    skill,
    label: `skill:${skill.name}`,
    description: skill.shortDescription ?? skill.description ?? "",
  }));

  return [...builtIn, ...providerCommands, ...skillItems];
}
