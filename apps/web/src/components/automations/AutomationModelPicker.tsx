import { useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@notcodex/client-runtime/scheduled-task-model";
import type { EnvironmentId, ModelSelection } from "@notcodex/contracts";
import { createModelSelection } from "@notcodex/shared/model";
import { useMemo } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { automationModelCatalog } from "../../modelSelection";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";

export function useAutomationModel(
  environmentId: EnvironmentId,
  project: ModelSelection | null,
  choice: ModelSelection | null,
) {
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const catalog = useMemo(() => automationModelCatalog(settings, providers), [settings, providers]);
  const selection =
    choice ?? scheduledTaskDefaultModel(catalog, project, settings.defaultModelSelection);
  const active =
    selection &&
    catalog.find(
      (item) =>
        item.instanceId === selection.instanceId &&
        item.models.some((model) => model.slug === selection.model),
    );
  return { catalog, selection, active, choice };
}

export function AutomationModelPicker({
  state,
  onChange,
  device = false,
}: {
  state: ReturnType<typeof useAutomationModel>;
  onChange: (selection: ModelSelection | null) => void;
  device?: boolean;
}) {
  const { catalog, selection, active, choice } = state;
  const initial = active ?? catalog[0];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {selection && !active ? (
        <span role="status" className="text-xs text-muted-foreground">
          {selection.instanceId} · {selection.model} is hidden or unavailable.{" "}
          {device
            ? "New tasks will use a fallback."
            : "Saving keeps this choice unless you replace it."}
        </span>
      ) : null}
      {initial ? (
        <ProviderModelPicker
          activeInstanceId={initial.instanceId}
          model={active && selection ? selection.model : ""}
          placeholder={!active ? "Replace model" : device && !choice ? "Automatic" : undefined}
          lockedProvider={null}
          instanceEntries={catalog.map((item) => item.entry)}
          modelOptionsByInstance={new Map(catalog.map((item) => [item.instanceId, item.models]))}
          triggerVariant="outline"
          onInstanceModelChange={(instanceId, model) => {
            onChange(
              selection?.instanceId === instanceId && selection.model === model
                ? selection
                : createModelSelection(instanceId, model),
            );
          }}
        />
      ) : (
        <span className="text-xs text-muted-foreground">
          No models available. Check provider settings.
        </span>
      )}
      {active && selection && (!device || choice) ? (
        <TraitsPicker
          provider={active.entry.driverKind}
          models={active.entry.models}
          model={selection.model}
          prompt=""
          onPromptChange={() => {}}
          modelOptions={selection.options}
          allowPromptInjectedEffort={false}
          triggerVariant="outline"
          onModelOptionsChange={(options) =>
            onChange(createModelSelection(selection.instanceId, selection.model, options))
          }
        />
      ) : null}
      {choice ? (
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
          {device ? "Reset" : "Use defaults"}
        </Button>
      ) : null}
    </div>
  );
}
