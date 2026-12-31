import { useAtomValue } from "@effect/atom-react";
import { parseLoopInputs, type CheckedLoop } from "@notcodex/client-runtime/integrations/loopy";
import { scheduledTaskDefaultModel } from "@notcodex/client-runtime/scheduled-task-model";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import { LOOPY_MAX_STEP_MINUTES } from "@notcodex/contracts/integrations/loopy";
import type { ModelSelection } from "@notcodex/contracts/modelSelection";
import type { RuntimeMode } from "@notcodex/contracts/providerPolicy";
import { createModelSelection, pickModelSelection } from "@notcodex/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../../modelSelection";
import { providerInstanceEntriesFor } from "../../../providerInstances";
import { useProjects } from "../../../state/entities";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ProviderModelPicker } from "../../chat/ProviderModelPicker";
import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeDenial,
} from "../../chat/runtimeModeConfig";
import { TraitsPicker } from "../../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../../settings/settingsLayout";
import { Button } from "../../ui/button";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { Field } from "../Field";
import { loopyEnvironment } from "./state";

const DEFAULT_STEP_MINUTES = 30;

/** Where and how the checked loop runs. `check` is null until the current text can run. */
export function LoopRunForm({
  environmentId,
  check,
}: {
  readonly environmentId: EnvironmentId;
  readonly check: CheckedLoop | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const mayRun = useAtomValue(loopyEnvironment.run.permissionAtom(environmentId));
  const run = useAtomCommand(loopyEnvironment.run, { reportFailure: false });
  const [projectId, setProjectId] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<ModelSelection | null>(null);
  const [pickedMode, setPickedMode] = useState<RuntimeMode>("auto-accept-edits");
  const [stepMinutes, setStepMinutes] = useState<number | null>(DEFAULT_STEP_MINUTES);
  const [inputsText, setInputsText] = useState("{}");
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const project =
    projects.find(({ id }) => id === projectId) ??
    // With more than one project the user picks, so that agents never work in the wrong one.
    (projects.length === 1 ? projects[0] : undefined);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);
  const model =
    pickedModel !== null &&
    instanceEntries.some((entry) => entry.instanceId === pickedModel.instanceId && entry.enabled)
      ? pickedModel
      : scheduledTaskDefaultModel({ settings, providers, managedPolicy }, project ?? null);
  const entry = instanceEntries.find(({ instanceId }) => instanceId === model?.instanceId);
  const { modes, mode } = resolveCompatibleRuntimeMode(
    pickedMode,
    providers.find(({ instanceId }) => instanceId === model?.instanceId)?.supportedRuntimeModes,
  );
  const modeDenial = runtimeModeDenial(managedPolicy, mode, m);

  const start = async () => {
    if (check === null || project === undefined || model === null) return;
    const inputs = parseLoopInputs(inputsText);
    if (inputs === null) {
      setProblem(gt`Inputs must be a JSON object, such as {"branch": "main"}.`);
      return;
    }
    setProblem(null);
    setStarting(true);
    const result = await run({
      environmentId,
      input: {
        requestId: check.requestId,
        projectId: project.id,
        yaml: check.yaml,
        inputs,
        modelSelection: model,
        runtimeMode: mode,
        stepTimeoutMinutes: stepMinutes ?? DEFAULT_STEP_MINUTES,
      },
    });
    setStarting(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    void navigate({
      to: "/integration-runs",
      search: { env: environmentId, run: result.value.run.id },
    });
  };

  return (
    <div className="space-y-4 p-3 sm:p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={gt`Project`} htmlFor="loopy-project">
          <Select value={project?.id ?? null} onValueChange={(value) => setProjectId(value)}>
            <SelectTrigger size="sm" id="loopy-project">
              <SelectValue placeholder={gt`Select a project`}>{project?.title}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map(({ id, title }) => (
                <SelectItem key={id} value={id}>
                  {title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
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
                  setPickedModel(pickModelSelection(model, instanceId, next, instanceEntries))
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
                  setPickedModel(createModelSelection(model.instanceId, model.model, options))
                }
              />
            )}
          </div>
        </Field>
        <Field label={gt`Permissions`} htmlFor="loopy-mode">
          <Select
            value={mode}
            onValueChange={(value) => {
              if (value !== null) setPickedMode(value);
            }}
          >
            <SelectTrigger size="sm" id="loopy-mode">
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
        <Field label={gt`Longest step, in minutes`} htmlFor="loopy-step-minutes">
          <NumberField
            id="loopy-step-minutes"
            size="sm"
            className="w-32"
            min={1}
            max={LOOPY_MAX_STEP_MINUTES}
            value={stepMinutes}
            onValueChange={(value) => setStepMinutes(value === null ? null : Math.round(value))}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Fewer minutes`} />
              <NumberFieldInput />
              <NumberFieldIncrement aria-label={gt`More minutes`} />
            </NumberFieldGroup>
          </NumberField>
        </Field>
      </div>
      <Field label={gt`Inputs, as JSON`} htmlFor="loopy-inputs">
        <div className="font-mono">
          <Textarea
            id="loopy-inputs"
            size="sm"
            rows={2}
            dir="ltr"
            spellCheck={false}
            value={inputsText}
            onChange={(event) => setInputsText(event.target.value)}
          />
        </div>
      </Field>
      {mode === "approval-required" ? (
        <p className="text-xs text-muted-foreground">
          <T>In this mode a step stops at each question until you answer it in its thread.</T>
        </p>
      ) : null}
      {(problem ?? modeDenial) === undefined || (problem ?? modeDenial) === null ? null : (
        <p className="text-sm text-destructive-foreground" role="alert">
          {problem ?? modeDenial}
        </p>
      )}
      <Button
        size="sm"
        disabled={
          !mayRun ||
          starting ||
          check === null ||
          project === undefined ||
          model === null ||
          modeDenial !== undefined
        }
        onClick={() => void start()}
      >
        <PlayIcon />
        {starting ? <T>Starting…</T> : <T context="start a loop">Run loop</T>}
      </Button>
    </div>
  );
}
