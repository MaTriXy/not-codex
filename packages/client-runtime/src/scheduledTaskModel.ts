import type { ModelSelection, ProviderInstanceId } from "@notcodex/contracts";

export interface ScheduledTaskProvider {
  readonly instanceId: ProviderInstanceId;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly isDefault?: boolean | undefined;
  }>;
  readonly hiddenModels: readonly string[];
}

/** Use the same ordered, runnable choices as the picker. Never substitute a saved task model here. */
export function scheduledTaskDefaultModel(
  providers: readonly ScheduledTaskProvider[],
  project: ModelSelection | null,
  device: ModelSelection | null,
): ModelSelection | null {
  let hiddenDefault: ScheduledTaskProvider | undefined;
  for (const selection of [project, device]) {
    if (!selection) continue;
    const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
    if (!provider) continue;
    if (provider.models.some((model) => model.slug === selection.model)) return selection;
    if (provider.hiddenModels.includes(selection.model)) hiddenDefault ??= provider;
  }
  const candidates = hiddenDefault?.models.length ? [hiddenDefault] : providers;
  let first: ModelSelection | null = null;
  for (const { instanceId, models } of candidates) {
    for (const model of models) {
      const selection = { instanceId, model: model.slug };
      if (model.isDefault) return selection;
      first ??= selection;
    }
  }
  return first;
}
