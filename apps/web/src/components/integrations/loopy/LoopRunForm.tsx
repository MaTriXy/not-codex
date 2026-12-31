import { useAtomValue } from "@effect/atom-react";
import { parseLoopInputs, type CheckedLoop } from "@notcodex/client-runtime/integrations/loopy";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@notcodex/contracts/baseSchemas";
import { LOOPY_MAX_STEP_MINUTES } from "@notcodex/contracts/integrations/loopy";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../../state/entities";
import { useAtomCommand } from "../../../state/use-atom-command";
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
import { AgentFields, useAgentChoice } from "../AgentFields";
import { Field } from "../Field";
import { loopyEnvironment } from "./state";

const DEFAULT_STEP_MINUTES = 30;

/** Where and how the checked loop runs. `check` is null until the current text can run. */
export function LoopRunForm({
  environmentId,
  scopeProjectId,
  check,
}: {
  readonly environmentId: EnvironmentId;
  readonly scopeProjectId: ProjectId | undefined;
  readonly check: CheckedLoop | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const mayRun = useAtomValue(loopyEnvironment.run.permissionAtom(environmentId));
  const run = useAtomCommand(loopyEnvironment.run, { reportFailure: false });
  const [projectId, setProjectId] = useState<string | null>(scopeProjectId ?? null);
  const [stepMinutes, setStepMinutes] = useState<number | null>(DEFAULT_STEP_MINUTES);
  const [inputsText, setInputsText] = useState("{}");
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const project =
    projects.find(({ id }) => id === projectId) ??
    // With more than one project the user picks, so that agents never work in the wrong one.
    (projects.length === 1 ? projects[0] : undefined);
  const agent = useAgentChoice(environmentId, project, "auto-accept-edits");
  const { model, mode, modeDenial } = agent;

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
        <AgentFields choice={agent} idPrefix="loopy" />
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
