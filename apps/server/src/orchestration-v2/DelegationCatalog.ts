import {
  EnvironmentId,
  PeerAccess,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderInteractionMode,
  ProviderOptionSelection,
  ProviderOptionSelectionValue,
  RuntimeMode,
  ThreadId,
  TrimmedNonEmptyString,
  type ModelSelection,
  type ClientSettings,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
} from "@notcodex/contracts";
import {
  defaultProviderModel,
  getProviderOptionCurrentValue,
  providerAvailabilityIssue,
  resolveSelectableModel,
} from "@notcodex/shared/model";
import { foldSearchText } from "@notcodex/shared/path";
import { decodeClientSettingsJson } from "@notcodex/shared/clientSettings";
import { applyInstanceModelPreferences } from "@notcodex/shared/modelOrdering";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";

const strict = { parseOptions: { onExcessProperty: "error" as const } };
export const ProviderTarget = Schema.Struct({
  providerInstanceId: Schema.optional(ProviderInstanceId),
  driverKind: Schema.optional(ProviderDriverKind),
  model: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(
    Schema.Union([
      Schema.Array(ProviderOptionSelection),
      Schema.Record(TrimmedNonEmptyString, ProviderOptionSelectionValue),
    ]),
  ),
}).annotate(strict);
export const DelegationTarget = Schema.Struct({
  ...ProviderTarget.fields,
  environmentId: Schema.optionalKey(EnvironmentId),
  projectId: Schema.optionalKey(ProjectId),
}).annotate(strict);
type Target = typeof DelegationTarget.Type;
export const CapabilityInput = Schema.Struct({
  search: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  refresh: Schema.optional(Schema.Boolean),
}).annotate(strict);
const ModelOption = Schema.Struct({
  id: Schema.String,
  values: Schema.Array(ProviderOptionSelectionValue),
  default: Schema.optional(ProviderOptionSelectionValue),
});
const Model = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  favorite: Schema.optional(Schema.Literal(true)),
  options: Schema.optional(Schema.Array(ModelOption)),
});
export const CapabilityResult = Schema.Struct({
  parentThreadId: ThreadId,
  inheritedProviderInstanceId: ProviderInstanceId,
  inheritedModel: Schema.String,
  inheritedOptions: Schema.Array(ProviderOptionSelection),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  providers: Schema.Array(
    Schema.Struct({
      providerInstanceId: ProviderInstanceId,
      driverKind: ProviderDriverKind,
      displayName: Schema.NullOr(Schema.String),
      models: Schema.Array(Model),
      omittedModels: Schema.optional(Schema.Number),
      runtimeModes: Schema.Array(RuntimeMode),
      canRunChildTask: Schema.Boolean,
      canRunCrossProviderChildTask: Schema.Boolean,
      constraints: Schema.Array(Schema.String),
    }),
  ),
  features: Schema.Struct({
    appOwnedSubagents: Schema.Boolean,
    delegatedFollowUps: Schema.Boolean,
    queuedFollowUps: Schema.Boolean,
    activeFollowUps: Schema.Boolean,
    asyncPolling: Schema.Boolean,
    cancellation: Schema.Boolean,
    batchThreadCreation: Schema.Boolean,
    threadManagement: Schema.Boolean,
    incrementalThreadRead: Schema.Boolean,
    scheduledTasks: Schema.Boolean,
    maxBatchThreads: Schema.Number,
  }),
});

const delegationModes: readonly RuntimeMode[] = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
];
export function allowedModes(thread: RuntimeMode, session: RuntimeMode) {
  const last = Math.min(delegationModes.indexOf(thread), delegationModes.indexOf(session));
  return delegationModes.slice(0, last + 1);
}

export function requestedOptions(
  target: Target | undefined,
): readonly ProviderOptionSelection[] | undefined {
  const values = target?.options;
  if (values === undefined) return;
  if (Array.isArray(values)) return values;
  return Object.entries(values).map(([id, value]) => ({ id, value }));
}

function optionInfo(option: ProviderOptionDescriptor): typeof ModelOption.Type {
  const values =
    option.type === "boolean"
      ? [false, true]
      : option.options
          .filter((choice) => !option.promptInjectedValues?.includes(choice.id))
          .map((choice) => choice.id);
  const current = getProviderOptionCurrentValue(option);
  return {
    id: option.id,
    values,
    ...(current !== undefined && values.some((v) => v === current) ? { default: current } : {}),
  };
}
function modelInfo(model: ServerProviderModel, favorite: boolean): typeof Model.Type {
  const options = model.capabilities?.optionDescriptors;
  return {
    id: model.slug,
    ...(favorite ? { favorite: true as const } : {}),
    ...(model.name.toLowerCase() === model.slug.toLowerCase() ? {} : { label: model.name }),
    ...(options?.length ? { options: options.map(optionInfo) } : {}),
  };
}

const fullCatalog = new Set(["codex", "claudeAgent", "muse"]);
const limit = 8;
function shortlist(
  provider: ServerProvider,
  inherited: ModelSelection | undefined,
  search: readonly string[],
  favorites: ReadonlySet<string>,
) {
  const text = foldSearchText(
    [provider.instanceId, provider.driver, provider.displayName].join(" "),
  );
  const words = new Set([...text.split(/\s+/), ...text.split(/[^\p{L}\p{N}\p{M}]+/u)]);
  const matches = (m: ServerProviderModel) =>
    foldSearchText([m.slug, m.name, m.subProvider].join(" "));
  const terms = search.filter(
    (term) =>
      !words.has(term) &&
      (!text.includes(term) || provider.models.some((m) => matches(m).includes(term))),
  );
  if (terms.length) {
    const models = provider.models.filter((m) => {
      const name = matches(m);
      return terms.every((term) => name.includes(term));
    });
    return { listed: models.slice(0, limit), omitted: Math.max(0, models.length - limit) };
  }
  const current = provider.models.filter((m) => !m.isLegacy);
  const visible = new Set(fullCatalog.has(provider.driver) ? current : current.slice(0, limit));
  const listed = provider.models.filter(
    (m) =>
      visible.has(m) ||
      m.isDefault ||
      m.isCustom ||
      favorites.has(m.slug) ||
      (inherited?.instanceId === provider.instanceId && m.slug === inherited.model),
  );
  return { listed, omitted: provider.models.length - listed.length };
}

function knownOptions(inherited: ModelSelection, model: ServerProviderModel | undefined) {
  const descriptors = model?.capabilities?.optionDescriptors;
  return inherited.options?.filter(
    (o) =>
      !descriptors ||
      descriptors.some(
        (d) =>
          d.id === o.id &&
          !(
            d.type === "select" &&
            typeof o.value === "string" &&
            d.promptInjectedValues?.includes(o.value)
          ),
      ),
  );
}

type Entry = { provider: ServerProvider; issue: string | undefined };
type Preferences = Pick<ClientSettings, "providerModelPreferences" | "favorites">;
function preferredModels(provider: ServerProvider, preferences?: Preferences) {
  const custom = preferences?.providerModelPreferences[provider.instanceId];
  const models = custom ? applyInstanceModelPreferences(provider.models, custom) : provider.models;
  const favorites = new Set(
    preferences?.favorites
      .filter((f) => f.provider === provider.instanceId)
      .map((f) => resolveSelectableModel(provider.driver, f.model, models) ?? f.model),
  );
  return { models, favorites };
}
function preferredSlug(provider: ServerProvider, preferences?: Preferences) {
  const { models, favorites } = preferredModels(provider, preferences);
  const favorite = models.find((model) => favorites.has(model.slug));
  if (favorite) return favorite.slug;
  if (preferences?.providerModelPreferences[provider.instanceId]?.modelOrder.length && models[0])
    return models[0].slug;
  return (defaultProviderModel({ models }) ?? defaultProviderModel(provider))?.slug;
}
export function describeProviders(
  entries: readonly Entry[],
  inherited: ModelSelection,
  runtimeModes: readonly RuntimeMode[],
  search?: string,
  preferences?: Preferences,
) {
  const model = entries
    .find((e) => e.provider.instanceId === inherited.instanceId)
    ?.provider.models.find((m) => m.slug === inherited.model);
  return {
    inheritedProviderInstanceId: inherited.instanceId,
    inheritedModel: inherited.model,
    inheritedOptions: knownOptions(inherited, model) ?? [],
    providers: describeProviderList(entries, runtimeModes, search, preferences, inherited),
  };
}
export function describeProviderList(
  entries: readonly Entry[],
  runtimeModes: readonly RuntimeMode[],
  search?: string,
  preferences?: Preferences,
  inherited?: ModelSelection,
) {
  const terms = foldSearchText(search ?? "")
    .split(/\s+/)
    .filter(Boolean);
  return entries.map(({ provider, issue }) => {
    const { models, favorites } = preferredModels(provider, preferences);
    const { listed, omitted } = shortlist({ ...provider, models }, inherited, terms, favorites);
    return {
      providerInstanceId: provider.instanceId,
      driverKind: provider.driver,
      displayName: provider.displayName ?? null,
      models: listed.map((m) => modelInfo(m, favorites.has(m.slug))),
      ...(omitted ? { omittedModels: omitted } : {}),
      runtimeModes,
      canRunChildTask: !issue,
      canRunCrossProviderChildTask: !issue,
      constraints: issue ? [issue] : [],
    };
  });
}

// A saved option can affect approvals. Only copy model controls that the
// selected provider advertises, never agent modes or prompt-injected values.
const savedModelControls = new Set([
  "reasoningEffort",
  "effort",
  "thinking",
  "variant",
  "serviceTier",
  "fast",
  "fastMode",
  "contextWindow",
]);
function savedOptions(
  selections: readonly (ModelSelection | null)[],
  provider: ServerProvider,
  model: ServerProviderModel | undefined,
) {
  if (!model) return;
  const saved = selections.find(
    (item) =>
      item?.instanceId === provider.instanceId &&
      item.options !== undefined &&
      resolveSelectableModel(provider.driver, item.model, provider.models) === model.slug,
  );
  const descriptors = model.capabilities?.optionDescriptors;
  const options = saved?.options?.filter(({ id, value }) => {
    if (!savedModelControls.has(id)) return false;
    const descriptor = descriptors?.find((d) => d.id === id);
    return descriptor && optionInfo(descriptor).values.includes(value);
  });
  return options?.length ? options : undefined;
}

export function resolveChildSelection(
  entries: readonly Entry[],
  inherited: ModelSelection | undefined,
  target?: Target,
  preferences?: Preferences,
  defaults: readonly (ModelSelection | null)[] = [],
): ModelSelection | string {
  const same = entries.find((e) => e.provider.instanceId === inherited?.instanceId);
  const entry = target?.providerInstanceId
    ? entries.find((e) => e.provider.instanceId === target.providerInstanceId)
    : target?.driverKind
      ? same?.provider.driver === target.driverKind && !same.issue
        ? same
        : entries.find(
            (e) =>
              e.provider.driver === target.driverKind &&
              !e.issue &&
              (target.model !== undefined || e.provider.models.length > 0),
          )
      : same;
  if (!entry) return "No eligible provider matches this target. Check orchestrator_capabilities.";
  if (entry.issue) return entry.issue;
  const { provider } = entry;
  if (target?.driverKind && provider.driver !== target.driverKind)
    return "The selected instance uses a different driver.";
  const instanceId = provider.instanceId;
  const inheritProvider = inherited !== undefined && instanceId === inherited.instanceId;
  const requested = target?.model;
  const model =
    requested === undefined
      ? inheritProvider
        ? inherited.model
        : preferredSlug(provider, preferences)
      : provider.models.length === 0 || (inheritProvider && requested === inherited.model)
        ? requested
        : resolveSelectableModel(provider.driver, requested, provider.models);
  if (!model) {
    if (!provider.models.length)
      return "Specify a model ID for this provider. Its catalog is empty.";
    const suffix = (slug: string) => slug.slice(slug.lastIndexOf("/") + 1).toLowerCase();
    const close = requested
      ? provider.models.filter((m) => suffix(m.slug) === suffix(requested))
      : [];
    const ranked = close.length
      ? close
      : provider.models.toSorted(
          (a, b) => Number(a.isLegacy ?? false) - Number(b.isLegacy ?? false),
        );
    const choices = ranked
      .slice(0, limit)
      .map((m) => m.slug)
      .join(", ");
    return (
      "Select a model from orchestrator_capabilities. Available models include " + choices + "."
    );
  }
  const slug = resolveSelectableModel(provider.driver, model, provider.models) ?? model;
  const advertised = provider.models.find((m) => m.slug === slug);
  const overrides = requestedOptions(target);
  const held =
    inheritProvider &&
    (resolveSelectableModel(provider.driver, inherited.model, provider.models) ??
      inherited.model) === slug
      ? knownOptions(inherited, advertised)
      : savedOptions(defaults, provider, advertised);
  if (!overrides) return { instanceId, model, ...(held ? { options: held } : {}) };
  const options = new Map((overrides.length ? (held ?? []) : []).map((o) => [o.id, o]));
  const seen = new Set<string>();
  for (const option of overrides) {
    if (seen.has(option.id)) return "Each model option must occur only once.";
    seen.add(option.id);
    const descriptor = advertised?.capabilities?.optionDescriptors?.find((d) => d.id === option.id);
    // A provider can omit descriptors for an existing custom model.
    // An unchanged selection is safe to echo, but never accept a new
    // undeclared option from a tool.
    if (
      options.get(option.id)?.value !== option.value &&
      (!descriptor || !optionInfo(descriptor).values.includes(option.value))
    )
      return "Invalid model option. Check orchestrator_capabilities for allowed values.";
    options.set(option.id, option);
  }
  return { instanceId, model, options: [...options.values()] };
}

// Only the desktop backend shares the local client's preference file.
// A browser's settings stay in its own storage.
export const makeDelegationModelPreferences = Effect.gen(function* () {
  const config = yield* ServerConfig;
  if (config.mode !== "desktop") return () => Effect.succeed(undefined);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return () =>
    fs.readFileString(path.join(config.stateDir, "client-settings.json")).pipe(
      Effect.flatMap(decodeClientSettingsJson),
      Effect.map(({ favorites, providerModelPreferences }) => ({
        favorites,
        providerModelPreferences,
      })),
      Effect.orElseSucceed(() => undefined),
    );
});

export const makeDelegationCatalog = Effect.gen(function* () {
  const registry = yield* ProviderRegistry;
  const providers = yield* ProviderService;
  const inspect = Effect.fn("DelegationCatalog.inspect")(function* (provider: ServerProvider) {
    const issue = providerAvailabilityIssue(provider);
    if (issue) return { provider, issue };
    const available = yield* Effect.gen(function* () {
      const info = yield* providers.getInstanceInfo(provider.instanceId);
      if (!info.enabled || info.driverKind !== provider.driver) return false;
      yield* providers.getCapabilities(provider.instanceId);
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
    return { provider, issue: available ? undefined : "The provider adapter is unavailable." };
  });
  return Effect.fn("DelegationCatalog.load")(function* (refresh: boolean, target?: Target) {
    const filter = (p: ServerProvider) =>
      !target ||
      (target.providerInstanceId
        ? p.instanceId === target.providerInstanceId
        : p.driver === target.driverKind);
    const cached = yield* registry.getProviders;
    const stale = cached.filter(
      (p) =>
        filter(p) &&
        p.enabled &&
        (refresh ||
          (p.installed && (p.status === "error" || p.auth.status === "unauthenticated")) ||
          (target?.model !== undefined &&
            !resolveSelectableModel(p.driver, target.model, p.models))),
    );
    if (stale.length)
      yield* Effect.forEach(stale, (p) => registry.refreshInstance(p.instanceId), {
        concurrency: 4,
        discard: true,
      });
    const current = stale.length ? yield* registry.getProviders : cached;
    return yield* Effect.forEach(current.filter(filter), inspect, { concurrency: 4 });
  });
});

export const PeerCapabilities = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  access: PeerAccess,
  providers: CapabilityResult.fields.providers,
  projects: Schema.Array(Schema.Struct({ projectId: ProjectId, title: Schema.String })),
  clientId: Schema.optionalKey(TrimmedNonEmptyString),
  remoteDelegation: Schema.Boolean,
  taskProjectId: Schema.optionalKey(ProjectId),
});
