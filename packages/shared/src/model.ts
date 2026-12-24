import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  MODEL_SLUG_ALIASES_BY_PROVIDER,
  type ModelCapabilities,
  type OrchestrationSession,
  type ModelSelection,
  type ServerProvider,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
} from "@notcodex/contracts";

const DEFAULT_PROVIDER_DRIVER_KIND = ProviderDriverKind.make("codex");

export interface SelectableModelOption {
  slug: string;
  name: string;
}

export function createModelCapabilities(input: {
  optionDescriptors: ReadonlyArray<ProviderOptionDescriptor>;
}): ModelCapabilities {
  return {
    optionDescriptors: input.optionDescriptors.map(cloneDescriptor),
  };
}

function getRawSelectionValueById(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | boolean | undefined {
  const selection = selections?.find((candidate) => candidate.id === id);
  return selection?.value;
}

export function getProviderOptionSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | boolean | undefined {
  return getRawSelectionValueById(selections, id);
}

export function getProviderOptionStringSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | undefined {
  const value = getProviderOptionSelectionValue(selections, id);
  return typeof value === "string" ? value : undefined;
}

export function getProviderOptionBooleanSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): boolean | undefined {
  const value = getProviderOptionSelectionValue(selections, id);
  return typeof value === "boolean" ? value : undefined;
}

export function getModelSelectionOptionValue(
  modelSelection: ModelSelection | null | undefined,
  id: string,
): string | boolean | undefined {
  return getProviderOptionSelectionValue(modelSelection?.options, id);
}

export function getModelSelectionStringOptionValue(
  modelSelection: ModelSelection | null | undefined,
  id: string,
): string | undefined {
  return getProviderOptionStringSelectionValue(modelSelection?.options, id);
}

export function getModelSelectionBooleanOptionValue(
  modelSelection: ModelSelection | null | undefined,
  id: string,
): boolean | undefined {
  return getProviderOptionBooleanSelectionValue(modelSelection?.options, id);
}

function resolveDescriptorChoiceValue(
  descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>,
  raw: string | null | undefined,
): string | undefined {
  const trimmed = trimOrNull(raw);
  if (!trimmed) {
    return descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id;
  }
  if (descriptor.options.length === 0) {
    return trimmed;
  }
  if (
    descriptor.promptInjectedValues?.includes(trimmed) &&
    descriptor.options.some((option) => option.id === trimmed)
  ) {
    return descriptor.options.find((option) => option.isDefault)?.id;
  }
  if (descriptor.options.some((option) => option.id === trimmed)) {
    return trimmed;
  }
  return descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id;
}

function cloneDescriptor(descriptor: ProviderOptionDescriptor): ProviderOptionDescriptor {
  return descriptor.type === "select"
    ? {
        ...descriptor,
        options: [...descriptor.options],
        ...(descriptor.promptInjectedValues
          ? { promptInjectedValues: [...descriptor.promptInjectedValues] }
          : {}),
      }
    : { ...descriptor };
}

function cloneSelection(selection: ProviderOptionSelection): ProviderOptionSelection {
  return { ...selection };
}

function withDescriptorCurrentValue(
  descriptor: ProviderOptionDescriptor,
  rawCurrentValue: string | boolean | undefined,
): ProviderOptionDescriptor {
  if (descriptor.type === "boolean") {
    if (typeof rawCurrentValue === "boolean") {
      return {
        ...descriptor,
        currentValue: rawCurrentValue,
      };
    }
    return descriptor;
  }
  const currentValue =
    typeof rawCurrentValue === "string"
      ? resolveDescriptorChoiceValue(descriptor, rawCurrentValue)
      : resolveDescriptorChoiceValue(descriptor, descriptor.currentValue);
  if (!currentValue) {
    const { currentValue: _unusedCurrentValue, ...rest } = descriptor;
    return rest;
  }
  return {
    ...descriptor,
    currentValue,
  };
}

export function getProviderOptionDescriptors(input: {
  caps: ModelCapabilities;
  selections?: ReadonlyArray<ProviderOptionSelection> | null | undefined;
}): ReadonlyArray<ProviderOptionDescriptor> {
  const { caps, selections } = input;
  const baseDescriptors = (caps.optionDescriptors ?? []).map(cloneDescriptor);

  return baseDescriptors.map((descriptor) =>
    withDescriptorCurrentValue(
      descriptor,
      getRawSelectionValueById(selections, descriptor.id) ?? descriptor.currentValue,
    ),
  );
}

export function getProviderOptionCurrentValue(
  descriptor: ProviderOptionDescriptor | null | undefined,
): string | boolean | undefined {
  if (!descriptor) {
    return undefined;
  }
  if (descriptor.type === "boolean") {
    return descriptor.currentValue;
  }
  if (descriptor.currentValue) {
    return descriptor.currentValue;
  }
  return descriptor.options.find((option) => option.isDefault)?.id;
}

export function getProviderOptionCurrentLabel(
  descriptor: ProviderOptionDescriptor | null | undefined,
): string | undefined {
  if (!descriptor) {
    return undefined;
  }
  if (descriptor.type === "boolean") {
    return typeof descriptor.currentValue === "boolean"
      ? descriptor.currentValue
        ? "On"
        : "Off"
      : undefined;
  }
  const currentValue = getProviderOptionCurrentValue(descriptor);
  if (typeof currentValue !== "string") {
    return undefined;
  }
  return descriptor.options.find((option) => option.id === currentValue)?.label;
}

export function buildProviderOptionSelectionsFromDescriptors(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | null | undefined,
): Array<ProviderOptionSelection> | undefined {
  if (!descriptors || descriptors.length === 0) {
    return undefined;
  }

  const nextSelections: Array<ProviderOptionSelection> = [];

  for (const descriptor of descriptors) {
    const value = getProviderOptionCurrentValue(descriptor);
    if (typeof value === "string" || typeof value === "boolean") {
      nextSelections.push({ id: descriptor.id, value });
    }
  }

  return nextSelections.length > 0 ? nextSelections : undefined;
}

export function getModelSelectionOptionDescriptors(
  modelSelection: ModelSelection | null | undefined,
  caps?: ModelCapabilities | null | undefined,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (!modelSelection) {
    return [];
  }
  if (!caps) {
    return [];
  }
  return getProviderOptionDescriptors({
    caps,
    selections: modelSelection.options,
  });
}

export function isClaudeUltrathinkPrompt(text: string | null | undefined): boolean {
  return typeof text === "string" && /\bultrathink\b/i.test(text);
}

export function normalizeModelSlug(
  model: string | null | undefined,
  provider: ProviderDriverKind = DEFAULT_PROVIDER_DRIVER_KIND,
): string | null {
  if (typeof model !== "string") {
    return null;
  }

  const trimmed = model.trim();
  if (!trimmed) {
    return null;
  }

  const aliases = MODEL_SLUG_ALIASES_BY_PROVIDER[provider] ?? {};
  const aliased = Object.prototype.hasOwnProperty.call(aliases, trimmed)
    ? aliases[trimmed]
    : undefined;
  return typeof aliased === "string" ? aliased : trimmed;
}

export function resolveSelectableModel(
  provider: ProviderDriverKind,
  value: string | null | undefined,
  options: ReadonlyArray<SelectableModelOption>,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const direct = options.find((option) => option.slug === trimmed);
  if (direct) {
    return direct.slug;
  }

  const byName = options.find((option) => option.name.toLowerCase() === trimmed.toLowerCase());
  if (byName) {
    return byName.slug;
  }

  const normalized = normalizeModelSlug(trimmed, provider);
  if (!normalized) {
    return null;
  }

  const resolved = options.find((option) => option.slug === normalized);
  return resolved ? resolved.slug : null;
}

function resolveModelSlug(model: string | null | undefined, provider: ProviderDriverKind): string {
  const normalized = normalizeModelSlug(model, provider);
  if (!normalized) {
    return DEFAULT_MODEL_BY_PROVIDER[provider] ?? DEFAULT_MODEL;
  }
  return normalized;
}

export function resolveModelSlugForProvider(
  provider: ProviderDriverKind,
  model: string | null | undefined,
): string {
  return resolveModelSlug(model, provider);
}

/** Trim a string, returning null for empty/missing values. */
export function trimOrNull<T extends string>(value: T | null | undefined): T | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim() as T;
  return trimmed || null;
}

function cloneSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
): Array<ProviderOptionSelection> {
  return selections.map(cloneSelection);
}

export function createModelSelection(
  instanceId: ProviderInstanceId,
  model: string,
  options?: ReadonlyArray<ProviderOptionSelection> | null,
): ModelSelection {
  const selections = options ? cloneSelections(options) : [];
  const base: ModelSelection = {
    instanceId,
    model,
  };
  return selections.length > 0 ? { ...base, options: selections } : base;
}

/**
 * Returns the effort value if it is a prompt-injected value according to
 * any select descriptor in the given capabilities, or null otherwise.
 *
 * Unlike a single `find`, this checks every descriptor so that the
 * correct descriptor's `promptInjectedValues` list is consulted even when
 * multiple select descriptors exist.
 */
export function resolvePromptInjectedEffort(
  caps: ModelCapabilities,
  rawEffort: string | null | undefined,
): string | null {
  const trimmed = trimOrNull(rawEffort);
  if (!trimmed) return null;
  const descriptors = getProviderOptionDescriptors({ caps });
  for (const descriptor of descriptors) {
    if (descriptor.type === "select" && descriptor.promptInjectedValues?.includes(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

export function applyClaudePromptEffortPrefix(
  text: string,
  effort: string | null | undefined,
): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return trimmed;
  }
  // Prefixing a slash command turns it into plain prose, so Claude never
  // runs it. Command names come from arbitrary file names ("/deploy.prod",
  // "/plugin:skill"), so accept any first token without a second slash;
  // absolute paths like "/home/theo/app.ts" keep the prefix.
  if (effort !== "ultrathink" || /^\/[^\s/]+(?:\s|$)/u.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("Ultrathink:")) {
    return trimmed;
  }
  return `Ultrathink:\n${trimmed}`;
}

/** Option order may differ across clients. Keep duplicate ids in first-match order. */
export function modelSelectionsEqual(left: ModelSelection, right: ModelSelection): boolean {
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  if (left.options === right.options) return true;
  if ((left.options?.length ?? 0) !== (right.options?.length ?? 0)) return false;
  const sorted = (selection: ModelSelection) =>
    [...(selection.options ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rightOptions = sorted(right);
  return sorted(left).every(
    ({ id, value }, index) =>
      id === rightOptions[index]?.id && value === rightOptions[index]?.value,
  );
}

// A draft or a pending provider transfer must not reconfigure another process.
export function canUpdateLiveClaudeModel(
  thread: {
    readonly session: Pick<
      OrchestrationSession,
      "providerName" | "providerInstanceId" | "status"
    > | null;
    readonly modelSelection: ModelSelection;
  },
  selection: ModelSelection,
): boolean {
  return (
    thread.session?.providerName === "claudeAgent" &&
    (thread.session.status === "running" || thread.session.status === "ready") &&
    thread.session.providerInstanceId === selection.instanceId &&
    thread.modelSelection.instanceId === selection.instanceId
  );
}

// Only an explicitly shared continuation identity permits a native resume.
export function needsProviderHandoff(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "continuation">>,
  sourceId: string,
  targetId: string,
): boolean {
  if (sourceId === targetId) return false;
  const source = providers.find((entry) => entry.instanceId === sourceId);
  const target = providers.find((entry) => entry.instanceId === targetId);
  return (
    !source?.continuation?.groupKey ||
    source.driver !== target?.driver ||
    source.continuation.groupKey !== target.continuation?.groupKey
  );
}

// The saved destination survives reload. A draft choice alone never authorizes a transfer.
export function pendingHandoffLabel(
  thread:
    | {
        readonly session: { readonly providerInstanceId?: string | null | undefined } | null;
        readonly providerSwitchTarget?: string | null | undefined;
        readonly latestTurn: { readonly state: string } | null;
      }
    | null
    | undefined,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "displayName">>,
): string | null {
  const source = thread?.session?.providerInstanceId;
  const target = thread?.providerSwitchTarget;
  if (!source || !target || source === target || thread.latestTurn?.state !== "completed")
    return null;
  const destination = providers.find((entry) => entry.instanceId === target);
  if (!destination) return null;
  const from = providers.find((entry) => entry.instanceId === source)?.displayName || source;
  const to = destination.displayName || target;
  return "Context handoff pending · " + (from === to ? source + " → " + target : from + " → " + to);
}

export function providerHandoffPrompt(
  target: Pick<ServerProvider, "instanceId" | "displayName">,
  returning: boolean,
): string {
  const name = target.displayName
    ? `${target.displayName} (${target.instanceId})`
    : target.instanceId;
  return returning
    ? `Cancel the pending switch and keep using ${name}?`
    : `Switch this thread to ${name}? Your next regular message will share recent completed conversation text with this provider. The handoff excludes previous attachments and session credentials.`;
}

export interface RestartProviderOption {
  readonly sourceProviderInstanceId: ProviderInstanceId;
  readonly selection: ModelSelection;
  readonly label: string;
}

type ProviderStatus = Pick<
  ServerProvider,
  "enabled" | "installed" | "availability" | "auth" | "status"
>;

// Keep provider diagnostics independent of private paths, account details
// and raw CLI output in the snapshot.
export function providerAvailabilityIssue(provider: ProviderStatus): string | undefined {
  if (provider.availability === "unavailable") return "Provider driver is unavailable.";
  if (!provider.enabled || provider.status === "disabled") return "Provider instance is disabled.";
  if (!provider.installed) return "Provider executable is not installed.";
  if (provider.auth.status === "unauthenticated") return "Provider is not authenticated.";
  if (provider.status === "error") return "Provider health check failed.";
  return undefined;
}

export function isRestartProviderAvailable(provider: ProviderStatus): boolean {
  return providerAvailabilityIssue(provider) === undefined;
}

export function defaultProviderModel(provider: Pick<ServerProvider, "models">) {
  return (
    provider.models.find((m) => m.isDefault) ??
    provider.models.find((m) => !m.isLegacy) ??
    provider.models[0]
  );
}

export function restartProviderOptions(
  providers: ReadonlyArray<
    ProviderStatus & Pick<ServerProvider, "instanceId" | "models" | "displayName">
  >,
  source: ProviderInstanceId,
): RestartProviderOption[] {
  return providers.flatMap((provider) => {
    if (provider.instanceId === source || !isRestartProviderAvailable(provider)) return [];
    const model = defaultProviderModel(provider);
    if (!model) return [];
    const name =
      provider.displayName && provider.displayName !== provider.instanceId
        ? `${provider.displayName} (${provider.instanceId})`
        : provider.instanceId;
    return [
      {
        sourceProviderInstanceId: source,
        selection: createModelSelection(provider.instanceId, model.slug),
        label: `${name} · ${model.name}`,
      },
    ];
  });
}

export function restartProviderPrompt(option: RestartProviderOption) {
  return `Stop the current turn and restart with ${option.label}? The provider receives your message and its attachments. It may resume the original conversation or receive recent text, including the interrupted prompt. Queued messages stay with their original providers and can carry recent text back when they run.`;
}
