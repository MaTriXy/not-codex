import { useAtomValue } from "@effect/atom-react";
import { scheduledTaskDefaultModel } from "@notcodex/client-runtime/scheduled-task-model";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import type { ModelSelection } from "@notcodex/contracts/modelSelection";
import type { RuntimeMode } from "@notcodex/contracts/providerPolicy";
import { createModelSelection, pickModelSelection } from "@notcodex/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import type { useProjects } from "../../state/entities";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeDenial,
} from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Field } from "./Field";

/** The agent that an integration starts in `project`: its model and what it may do alone. */
export function useAgentChoice(
  environmentId: EnvironmentId,
  project: ReturnType<typeof useProjects>[number] | undefined,
  initialMode: RuntimeMode,
) {
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const [pickedModel, setModel] = useState<ModelSelection | null>(null);
  const [pickedMode, setMode] = useState<RuntimeMode>(initialMode);

  const instanceEntries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);
  const model =
    pickedModel !== null &&
    instanceEntries.some((entry) => entry.instanceId === pickedModel.instanceId && entry.enabled)
      ? pickedModel
      : scheduledTaskDefaultModel({ settings, providers, managedPolicy }, project ?? null);
  const { modes, mode } = resolveCompatibleRuntimeMode(
    pickedMode,
    providers.find(({ instanceId }) => instanceId === model?.instanceId)?.supportedRuntimeModes,
  );
  return {
    environmentId,
    settings,
    providers,
    managedPolicy,
    instanceEntries,
    /** Null when no provider is set up. */
    model,
    setModel,
    modes,
    mode,
    setMode,
    /** Why the picked permissions are not allowed here. */
    modeDenial: runtimeModeDenial(managedPolicy, mode, m),
  };
}

export function AgentFields({
  choice,
  idPrefix,
}: {
  readonly choice: ReturnType<typeof useAgentChoice>;
  readonly idPrefix: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, settings, providers, managedPolicy, instanceEntries, model, modes, mode } =
    choice;
  const entry = instanceEntries.find(({ instanceId }) => instanceId === model?.instanceId);
  return (
    <>
      <Field label={gt`Model`}>
        <div className="flex flex-wrap items-center gap-1.5">
          {model === null ? (
            <p className="text-sm text-muted-foreground">
              <T>Set up a provider first.</T>
            </p>
          ) : (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={model.instanceId}
              model={model.model}
              lockedProvider={null}
              instanceEntries={instanceEntries}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                model.instanceId,
                model.model,
                { keepHiddenSelection: true },
              )}
              isComposerOwned={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              settingLabel={gt`Model`}
              onInstanceModelChange={(instanceId, next) =>
                choice.setModel(pickModelSelection(model, instanceId, next, instanceEntries))
              }
            />
          )}
          {model === null || entry === undefined ? null : (
            <TraitsPicker
              provider={entry.driverKind}
              models={entry.models}
              model={model.model}
              modelOptions={model.options ?? []}
              allowPromptInjectedEffort={false}
              includePlanAgent={selectsPlanAgent(model.options)}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                choice.setModel(createModelSelection(model.instanceId, model.model, options))
              }
            />
          )}
        </div>
      </Field>
      <Field label={gt`Permissions`} htmlFor={`${idPrefix}-mode`}>
        <Select
          value={mode}
          onValueChange={(value) => {
            if (value !== null) choice.setMode(value);
          }}
        >
          <SelectTrigger size="sm" id={`${idPrefix}-mode`}>
            <SelectValue>{resolveRuntimeModeOption(mode, m).label}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {modes.map((candidate) => {
              const { label, description } = resolveRuntimeModeOption(candidate, m);
              return (
                <SelectItem
                  key={candidate}
                  value={candidate}
                  label={label}
                  disabled={runtimeModeDenial(managedPolicy, candidate, m) !== undefined}
                >
                  <span className="block truncate">{label}</span>
                  <span className="block text-xs text-muted-foreground">{description}</span>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      </Field>
    </>
  );
}
