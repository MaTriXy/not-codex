import { useAtom } from "@effect/atom-react";
import { currentLoopCheck, type CheckedLoop } from "@notcodex/client-runtime/integrations/loopy";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationDescriptor } from "@notcodex/contracts/integrations/base";
import type { LoopyDiagnostic } from "@notcodex/contracts/integrations/loopy";
import { T, useGT, useMessages, Var } from "gt-react";
import { FileUpIcon, ShieldCheckIcon } from "lucide-react";
import { useRef, useState } from "react";

import { cn, randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "../../settings/settingsLayout";
import { useSearchableSetting } from "../../settings/settingsSearch";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { Field } from "../Field";
import { LoopRunForm } from "./LoopRunForm";
import { loopDraftAtom, loopyEnvironment } from "./state";

const DIAGNOSTIC_CLASSES: Readonly<Record<LoopyDiagnostic["level"], string>> = {
  error: "text-destructive-foreground",
  warning: "text-warning-foreground",
  info: "text-muted-foreground",
};

export function LoopySettings({
  environmentId,
  integration,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly integration: IntegrationDescriptor;
  readonly projectId: ProjectId | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const [draft, setDraft] = useAtom(loopDraftAtom);
  const [lastCheck, setLastCheck] = useState<CheckedLoop | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notes, setNotes] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState<"load" | "check" | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const guide = useEnvironmentQuery(loopyEnvironment.guide({ environmentId, input: {} }));
  const yaml = draft ?? guide.data?.starter ?? "";
  const newSpec = useAtomCommand(loopyEnvironment.newSpec, { reportFailure: false });
  const infer = useAtomCommand(loopyEnvironment.infer, { reportFailure: false });
  const verify = useAtomCommand(loopyEnvironment.verify, { reportFailure: false });
  const check = currentLoopCheck(lastCheck, { environmentId, yaml });

  const replaceDraft = (next: string, nextNotes: ReadonlyArray<string> = []) => {
    setDraft(next);
    setNotes(nextNotes);
    setProblem(null);
  };

  const startFrom = async (kind: "recipe" | "blueprint", name: string) => {
    setBusy("load");
    const result = await newSpec({
      environmentId,
      input: { id: `my-${name}`, from: { kind, name } },
    });
    setBusy(null);
    if (result._tag === "Success") replaceDraft(result.value.yaml);
    else setProblem(atomCommandFailureMessage(result, m));
  };

  const readScript = async (file: File) => {
    setBusy("load");
    const result = await infer({
      environmentId,
      input: { filename: file.name, source: await file.text() },
    });
    setBusy(null);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    const { yaml: inferred, notes: found, secretsFound } = result.value;
    replaceDraft(inferred, [
      ...(secretsFound.length === 0
        ? []
        : [
            gt`These names look like secrets. Do not put their values in a loop: ${{ names: secretsFound.join(", ") }}`,
          ]),
      ...found,
    ]);
  };

  const runCheck = async () => {
    setBusy("check");
    setProblem(null);
    const result = await verify({ environmentId, input: { yaml } });
    setBusy(null);
    if (result._tag === "Success") {
      setLastCheck({ environmentId, yaml, result: result.value, requestId: randomUUID() });
    } else setProblem(atomCommandFailureMessage(result, m));
  };

  return (
    <SettingsSection
      {...setting("monkey-d-loopy")}
      titleAction={
        integration.version === null ? null : (
          <Badge variant="outline" size="sm" className="ms-1">
            {integration.version}
          </Badge>
        )
      }
      description={gt`Write a loop of agent steps with clear limits, check it, then run it. A run keeps a journal, so it can continue after a restart.`}
    >
      <div className="space-y-4 p-3 sm:p-4">
        {integration.detail === null ? null : (
          <p className="text-sm text-muted-foreground">{integration.detail}</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={null}
            disabled={busy !== null || guide.data === null}
            onValueChange={(value: string | null) => {
              const [kind, name] = value?.split(":") ?? [];
              if ((kind === "recipe" || kind === "blueprint") && name) void startFrom(kind, name);
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto max-w-72"
              aria-label={gt`Start from a recipe`}
            >
              <SelectValue>{gt`Start from a recipe`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectGroup>
                <SelectGroupLabel>
                  <T context="ready-made loops">Recipes</T>
                </SelectGroupLabel>
                {guide.data?.recipes.map(({ name, title, summary }) => (
                  <SelectItem key={name} value={`recipe:${name}`} label={title}>
                    <span className="block truncate">{title}</span>
                    <span className="block max-w-96 truncate text-xs text-muted-foreground">
                      {summary}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
              <SelectGroup>
                <SelectGroupLabel>
                  <T context="empty loop structures">Blueprints</T>
                </SelectGroupLabel>
                {guide.data?.blueprints.map(({ name, description }) => (
                  <SelectItem key={name} value={`blueprint:${name}`} label={name}>
                    <span className="block truncate">{name}</span>
                    <span className="block max-w-96 truncate text-xs text-muted-foreground">
                      {description}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectPopup>
          </Select>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => filePicker.current?.click()}
          >
            <FileUpIcon />
            <T>Draft from a script</T>
          </Button>
          <input
            ref={filePicker}
            type="file"
            hidden
            accept=".js,.mjs,.cjs,.ts,.mts,.sh,.bash,.loopy,.jsonl"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void readScript(file);
            }}
          />
          {guide.data === null ? null : (
            <a
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              href={guide.data.guideUrl}
              target="_blank"
              rel="noreferrer"
            >
              <T>How to write a loop</T>
            </a>
          )}
        </div>
        <Field label={gt({ context: "YAML text of a loop" })`Loop`} htmlFor="loopy-spec">
          <div className="font-mono">
            <Textarea
              id="loopy-spec"
              // Fixed, so the page does not move under the reader when the first loop loads.
              style={{ height: "24rem" }}
              size="sm"
              dir="ltr"
              spellCheck={false}
              value={yaml}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={busy !== null} onClick={() => void runCheck()}>
            <ShieldCheckIcon />
            {busy === "check" ? <T>Checking…</T> : <T context="verify a loop">Check loop</T>}
          </Button>
          <p className="text-sm text-muted-foreground" role="status">
            {check === null ? (
              <T>Check the loop before you run it. A check runs no agent and no command.</T>
            ) : check.result.ready ? (
              check.result.score === null ? (
                <T>Ready to run.</T>
              ) : (
                <T>
                  Ready to run. Score <Var>{check.result.score}</Var> of 100.
                </T>
              )
            ) : (
              <T>This loop cannot run yet.</T>
            )}
          </p>
        </div>
        {problem === null ? null : (
          <p className="text-sm text-destructive-foreground" role="alert">
            {problem}
          </p>
        )}
        {notes.length === 0 ? null : (
          <ul className="list-disc space-y-1 ps-5 text-xs text-muted-foreground">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        {check === null || check.result.diagnostics.length === 0 ? null : (
          <ul className="space-y-1 text-xs" aria-label={gt`What the check found`}>
            {check.result.diagnostics.map(({ level, message, path }) => (
              <li
                key={`${level}:${path}:${message}`}
                className={cn("wrap-anywhere", DIAGNOSTIC_CLASSES[level])}
              >
                {path === null ? null : <code className="me-1.5 font-mono">{path}</code>}
                {message}
              </li>
            ))}
          </ul>
        )}
      </div>
      <LoopRunForm
        // Another project in the settings scope is a new choice.
        key={projectId ?? "all"}
        environmentId={environmentId}
        scopeProjectId={projectId}
        check={check?.result.ready ? check : null}
      />
    </SettingsSection>
  );
}
