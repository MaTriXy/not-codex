import {
  type McpServerTransport,
  type McpServers,
  type ProjectId,
  type ThreadToolOverrides,
  type SkillSwitch,
  ServerSettings,
  type ServerSettingsPatch,
} from "@notcodex/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { deepMerge } from "./Struct.ts";
import { fromLenientJson } from "./schemaJson.ts";
import { createModelSelection } from "./model.ts";

// Arguments compare one by one: `["a b"]` and `["a", "b"]` show the same command line.
export function sameMcpAddress(found: McpServerTransport, saved: McpServerTransport): boolean {
  if (found.type === "http" || saved.type === "http") {
    return found.type === "http" && saved.type === "http" && found.url === saved.url;
  }
  return (
    found.command === saved.command &&
    found.args.length === saved.args.length &&
    found.args.every((arg, index) => arg === saved.args[index])
  );
}

// A redacted value is a reference to an existing secret. Never send one to
// another destination just because a client reused the same server name.
export function canKeepMcpSecrets(
  previous: McpServerTransport | undefined,
  next: McpServerTransport,
) {
  const vars = next.type === "http" ? next.headers : next.env;
  const kept = vars.filter((v) => v.sensitive && v.valueRedacted);
  if (!kept.length) return true;
  if (!previous || !sameMcpAddress(previous, next)) return false;
  const stored = previous.type === "http" ? previous.headers : previous.env;
  return kept.every((v) =>
    stored.some(
      (old) => old.name === v.name && old.sensitive && (old.valueRedacted || old.value.length > 0),
    ),
  );
}

// Providers can discover the same skill through multiple paths and spellings.
export function updateSkillSwitch(
  current: Readonly<Record<string, boolean>> | undefined,
  { name, enabled }: SkillSwitch,
) {
  const key = name.toLowerCase();
  const result = Object.fromEntries(
    Object.entries(current ?? {}).filter(([entry]) => entry.toLowerCase() !== key),
  );
  if (enabled !== null) result[name] = enabled;
  return result;
}

export function resolveDisabledSkills(
  settings: Pick<ServerSettings, "disabledSkills" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
  thread?: ThreadToolOverrides,
): readonly string[] {
  const disabled = new Map(settings.disabledSkills.map((name) => [name.toLowerCase(), name]));
  const project = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  const set = (name: string, off: boolean) => {
    const key = name.toLowerCase();
    if (off) disabled.set(key, disabled.get(key) ?? name);
    else disabled.delete(key);
  };
  for (const [name, off] of Object.entries(project?.disabledSkills ?? {})) set(name, off);
  for (const [name, on] of Object.entries(thread?.skills ?? {})) set(name, !on);
  return [...disabled.values()].sort();
}

export function resolveMcpSettings(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">,
  projectId: ProjectId | null,
  thread?: ThreadToolOverrides,
): McpServers {
  const result = { ...settings.mcpServers };
  const project = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  for (const [name, override] of Object.entries(project?.mcpServers ?? {})) {
    const transport = override.transport ?? result[name]?.transport;
    if (transport) result[name] = { enabled: override.enabled, transport };
  }
  for (const [name, enabled] of Object.entries(thread?.mcpServers ?? {})) {
    const server = result[name];
    if (server) result[name] = { ...server, enabled };
  }
  return result;
}

const ServerSettingsJson = fromLenientJson(ServerSettings);
const decodeServerSettingsJson = Schema.decodeUnknownOption(ServerSettingsJson);

export interface PersistedServerObservabilitySettings {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
}

export function normalizePersistedServerSettingString(
  value: string | null | undefined,
): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function extractPersistedServerObservabilitySettings(input: {
  readonly observability?: {
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
  };
}): PersistedServerObservabilitySettings {
  return {
    otlpTracesUrl: normalizePersistedServerSettingString(input.observability?.otlpTracesUrl),
    otlpMetricsUrl: normalizePersistedServerSettingString(input.observability?.otlpMetricsUrl),
  };
}

export function parsePersistedServerObservabilitySettings(
  raw: string,
): PersistedServerObservabilitySettings {
  const decoded = decodeServerSettingsJson(raw);
  if (Option.isSome(decoded)) {
    return extractPersistedServerObservabilitySettings(decoded.value);
  }
  return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
}

function shouldReplaceTextGenerationModelSelection(
  patch: ServerSettingsPatch["textGenerationModelSelection"] | undefined,
): boolean {
  return Boolean(patch && (patch.instanceId !== undefined || patch.model !== undefined));
}

function mergeModelSelectionOptionsById(input: {
  current: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
  patch: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
}): Array<{ id: string; value: string | boolean }> | undefined {
  if (input.patch === undefined) {
    return input.current ? [...input.current] : undefined;
  }
  if (input.patch.length === 0) {
    return undefined;
  }

  const merged = new Map((input.current ?? []).map((selection) => [selection.id, selection.value]));
  for (const selection of input.patch) {
    merged.set(selection.id, selection.value);
  }
  return [...merged.entries()].map(([id, value]) => ({ id, value }));
}

/**
 * Applies a server settings patch while treating textGenerationModelSelection as
 * replace-on-provider/model updates. This prevents stale nested options from
 * surviving a reset patch that intentionally omits options.
 */
export function applyServerSettingsPatch(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettings {
  const selectionPatch = patch.textGenerationModelSelection;
  const {
    automaticGitFetchInterval,
    defaultModelSelection,
    initializeThreadSettlement,
    mcpServers,
    setProjectMcpServer,
    setSkill,
    ...patchForMerge
  } = patch;
  const servers = { ...current.mcpServers };
  for (const [name, server] of Object.entries(mcpServers ?? {})) {
    if (server === null) delete servers[name];
    else servers[name] = server;
  }
  const next = deepMerge(current, patchForMerge);
  const projects = { ...current.projectSettingsOverrides };
  if (setProjectMcpServer) {
    const { projectId, name, server } = setProjectMcpServer;
    const { mcpServers: existing, ...rest } = projects[projectId] ?? {};
    const entries = { ...existing };
    if (server === null) delete entries[name];
    else entries[name] = server;
    if (Object.keys(entries).length) projects[projectId] = { ...rest, mcpServers: entries };
    else if (Object.keys(rest).length) projects[projectId] = rest;
    else delete projects[projectId];
  }
  let disabledSkills = current.disabledSkills;
  if (setSkill) {
    const { projectId, name, enabled } = setSkill;
    if (projectId === undefined) {
      disabledSkills = current.disabledSkills.filter(
        (entry) => entry.toLowerCase() !== name.toLowerCase(),
      );
      if (enabled === false) disabledSkills = [...disabledSkills, name].sort();
    } else {
      const { disabledSkills: existing, ...rest } = projects[projectId] ?? {};
      const entries = updateSkillSwitch(existing, {
        name,
        enabled: enabled === null ? null : !enabled,
      });
      if (Object.keys(entries).length) projects[projectId] = { ...rest, disabledSkills: entries };
      else if (Object.keys(rest).length) projects[projectId] = rest;
      else delete projects[projectId];
    }
  }
  const nextWithReplacements = {
    ...next,
    ...(defaultModelSelection !== undefined ? { defaultModelSelection } : {}),
    disabledSkills,
    projectSettingsOverrides: projects as ServerSettings["projectSettingsOverrides"],
    mcpServers: servers,
    // A second client can finish hydrating after another client saved a new policy.
    ...(!next.threadSettlement && initializeThreadSettlement
      ? { threadSettlement: initializeThreadSettlement }
      : {}),
    ...(patch.providerInstances !== undefined
      ? { providerInstances: patch.providerInstances }
      : {}),
    ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
  };
  if (!selectionPatch) {
    return nextWithReplacements;
  }

  const instanceId = selectionPatch.instanceId ?? current.textGenerationModelSelection.instanceId;
  const model = selectionPatch.model ?? current.textGenerationModelSelection.model;
  const options = shouldReplaceTextGenerationModelSelection(selectionPatch)
    ? selectionPatch.options
    : mergeModelSelectionOptionsById({
        current: current.textGenerationModelSelection.options,
        patch: selectionPatch.options,
      });

  return {
    ...nextWithReplacements,
    textGenerationModelSelection: createModelSelection(instanceId, model, options),
  };
}
