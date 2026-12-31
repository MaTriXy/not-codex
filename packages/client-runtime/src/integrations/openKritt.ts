import {
  OPEN_KRITT_WS_METHODS,
  type OpenKrittCatalog,
  type OpenKrittScan,
  type OpenKrittScanConfiguration,
} from "@notcodex/contracts/integrations/openKritt";
import { isFinishedIntegrationRun } from "@notcodex/contracts/integrations/runs";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

export function createOpenKrittEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:status",
      tag: OPEN_KRITT_WS_METHODS.status,
      staleTimeMs: 1_000,
      refreshIntervalMs: 10_000,
    }),
    catalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:catalog",
      tag: OPEN_KRITT_WS_METHODS.catalog,
      staleTimeMs: 30_000,
    }),
    projectSource: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:project-source",
      tag: OPEN_KRITT_WS_METHODS.projectSource,
      staleTimeMs: 1_000,
      refreshIntervalMs: 10_000,
    }),
    scans: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:scans",
      tag: OPEN_KRITT_WS_METHODS.scans,
      staleTimeMs: 1_000,
      refreshIntervalMs: 5_000,
    }),
    scan: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:scan",
      tag: OPEN_KRITT_WS_METHODS.scan,
      staleTimeMs: 1_000,
      refreshIntervalMs: 2_000,
      isFinal: isFinishedIntegrationRun,
    }),
    findings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:findings",
      tag: OPEN_KRITT_WS_METHODS.findings,
      staleTimeMs: 5_000,
      refreshIntervalMs: 10_000,
      isFinal: ({ complete }) => complete,
    }),
    compare: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:open-kritt:compare",
      tag: OPEN_KRITT_WS_METHODS.compare,
      staleTimeMs: 5_000,
      refreshIntervalMs: 10_000,
      isFinal: ({ reason }) => reason !== "scans-incomplete",
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:configure",
      tag: OPEN_KRITT_WS_METHODS.configure,
    }),
    testConnection: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:test-connection",
      tag: OPEN_KRITT_WS_METHODS.testConnection,
    }),
    previewSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:preview-snapshot",
      tag: OPEN_KRITT_WS_METHODS.previewSnapshot,
    }),
    createSnapshot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:create-snapshot",
      tag: OPEN_KRITT_WS_METHODS.createSnapshot,
    }),
    launch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:launch",
      tag: OPEN_KRITT_WS_METHODS.launch,
    }),
    choosePolicy: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:choose-policy",
      tag: OPEN_KRITT_WS_METHODS.choosePolicy,
    }),
    pause: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:pause",
      tag: OPEN_KRITT_WS_METHODS.pause,
    }),
    remediate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:open-kritt:remediate",
      tag: OPEN_KRITT_WS_METHODS.remediate,
    }),
  };
}

/** The address names the computer of the server itself. The server decides, this only asks early. */
export function isLocalKrittAddress(serverUrl: string): boolean {
  try {
    const { hostname } = new URL(serverUrl);
    return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(hostname);
  } catch {
    return false;
  }
}

/** One `name=value` on each line, or null when a line is something else. */
export function parseScanExtra(text: string): Readonly<Record<string, string>> | null {
  const extra: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const at = line.indexOf("=");
    const name = line.slice(0, at).trim();
    if (at < 1 || name === "") return null;
    extra[name] = line.slice(at + 1).trim();
  }
  return extra;
}

/** The settings of the newest scan, without what Open Kritt no longer has. */
export function initialScanConfiguration(
  catalog: OpenKrittCatalog,
  scans: ReadonlyArray<Pick<OpenKrittScan, "configuration">>,
): OpenKrittScanConfiguration {
  const last = scans[0]?.configuration;
  const kept = (items: ReadonlyArray<{ readonly id: string }>, id: string | undefined) =>
    items.some((item) => item.id === id) ? id : undefined;
  const first = (items: ReadonlyArray<{ readonly id: string }>, id: string | undefined) =>
    kept(items, id) ?? items[0]?.id ?? "";
  const keptAll = (items: ReadonlyArray<{ readonly id: string }>, ids: ReadonlyArray<string>) =>
    ids.filter((id) => items.some((item) => item.id === id));
  const providerId = first(catalog.modelProviders, last?.providerId);
  const sameProvider = providerId === last?.providerId;
  const scripts = keptAll(catalog.postScripts, last?.postScriptIds ?? []);
  const [firstScript] = catalog.postScripts;
  return {
    workflowId: first(catalog.workflows, last?.workflowId),
    postScriptIds: scripts.length > 0 || firstScript === undefined ? scripts : [firstScript.id],
    agentSkillIds: keptAll(catalog.agentSkills, last?.agentSkillIds ?? []),
    severityRankerId: first(catalog.severityRankers, last?.severityRankerId),
    providerId,
    modelId: sameProvider
      ? last.modelId
      : (catalog.modelProviders.find(({ id }) => id === providerId)?.models[0]?.id ?? ""),
    ...(sameProvider && last.harness !== undefined ? { harness: last.harness } : {}),
    thinkingEffort: last?.thinkingEffort ?? "default",
    jobLimit: last?.jobLimit ?? 1,
    ...(last?.scope === undefined ? {} : { scope: last.scope }),
    ...(last?.extra === undefined ? {} : { extra: last.extra }),
  };
}
