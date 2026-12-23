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
  sideChatsAvailable = false,
  freshContextAvailable = false,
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

  const offerClear = hasThread && freshContextAvailable && rangeStart === 0;
  if (offerClear && "clear".includes(q))
    builtIn.push({
      id: "cmd:clear",
      type: "slash-command",
      command: "clear",
      label: "/clear",
      description: "Start the next message in a fresh session",
    });
  const offerSideChats = hasThread && sideChatsAvailable && rangeStart === 0;
  if (offerSideChats) {
    for (const command of ["side", "btw"]) {
      if (command.includes(q))
        builtIn.push({
          id: "cmd:" + command,
          type: "slash-command",
          command,
          label: "/" + command,
          description: "Ask a question in a side chat",
        });
    }
  }
  const providerCommands: ComposerCommandItem[] = [];
  for (const command of selectedProviderStatus?.slashCommands ?? []) {
    if (!command.name.toLowerCase().includes(q)) continue;
    if (offerClear && command.name.toLowerCase() === "clear") continue;
    if (offerSideChats && /^(side|btw)$/i.test(command.name)) continue;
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
