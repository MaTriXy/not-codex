import { useAtomValue } from "@effect/atom-react";
import {
  initialScanConfiguration,
  parseScanExtra,
} from "@notcodex/client-runtime/integrations/openKritt";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@notcodex/contracts/baseSchemas";
import {
  OpenKrittThinkingEffort,
  type OpenKrittCatalog,
  type OpenKrittCatalogItem,
  type OpenKrittProjectSource,
  type OpenKrittScan,
  type OpenKrittScanConfiguration,
  type OpenKrittSnapshotPreview,
} from "@notcodex/contracts/integrations/openKritt";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { FolderSearchIcon, RefreshCwIcon, SettingsIcon, ShieldIcon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../../ui/number-field";
import { Radio, RadioGroup } from "../../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { Field } from "../Field";
import { openKrittEnvironment } from "./state";

const HARNESSES = { codex: "Codex", "claude-code": "Claude Code", cursor: "Cursor" } as const;
type Harness = keyof typeof HARNESSES;

/** Loads what a new scan can use. `rescanOf` is the scan that the new one repeats. */
export function NewScanForm({
  environmentId,
  projectId,
  scans,
  rescanOf,
  onLaunched,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly scans: ReadonlyArray<OpenKrittScan>;
  readonly rescanOf: OpenKrittScan | null;
  readonly onLaunched: () => void;
}) {
  const catalog = useEnvironmentQuery(openKrittEnvironment.catalog({ environmentId, input: {} }));
  const source = useEnvironmentQuery(
    openKrittEnvironment.projectSource({ environmentId, input: { projectId } }),
  );
  const problem = catalog.error ?? source.error;
  return (
    <section className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <h2 className="text-base font-semibold">
        {rescanOf === null ? <T>New scan</T> : <T>Check a fix with a new scan</T>}
      </h2>
      {catalog.data !== null && source.data !== null ? (
        <ScanForm
          environmentId={environmentId}
          projectId={projectId}
          catalog={catalog.data}
          source={source.data}
          scans={rescanOf === null ? scans : [rescanOf]}
          rescanOf={rescanOf}
          onLaunched={onLaunched}
        />
      ) : problem === null ? (
        <p className="text-sm text-muted-foreground" role="status">
          <T>Asking Open Kritt what it offers…</T>
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-destructive-foreground" role="alert">
            {problem}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              catalog.refresh();
              source.refresh();
            }}
          >
            <RefreshCwIcon />
            <T>Try again</T>
          </Button>
        </div>
      )}
    </section>
  );
}

function ScanForm({
  environmentId,
  projectId,
  catalog,
  source,
  scans,
  rescanOf,
  onLaunched,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly catalog: OpenKrittCatalog;
  readonly source: OpenKrittProjectSource;
  readonly scans: ReadonlyArray<OpenKrittScan>;
  readonly rescanOf: OpenKrittScan | null;
  readonly onLaunched: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const mayLaunch = useAtomValue(openKrittEnvironment.launch.permissionAtom(environmentId));
  const options = { reportFailure: false } as const;
  const launch = useAtomCommand(openKrittEnvironment.launch, options);
  const previewSnapshot = useAtomCommand(openKrittEnvironment.previewSnapshot, options);
  const createSnapshot = useAtomCommand(openKrittEnvironment.createSnapshot, options);
  const [configuration, setConfiguration] = useState<OpenKrittScanConfiguration>(() =>
    initialScanConfiguration(catalog, scans),
  );
  const [extraText, setExtraText] = useState(() =>
    Object.entries(configuration.extra ?? {})
      .map(([name, value]) => `${name}=${value}`)
      .join("\n"),
  );
  const [pickedKind, setPickedKind] = useState<"remote" | "local" | null>(null);
  const [preview, setPreview] = useState<OpenKrittSnapshotPreview | null>(null);
  // Made for one confirmed list of files, so that a second press does not copy them again.
  const [snapshot, setSnapshot] = useState<{ readonly digest: string; readonly id: string }>();
  const [requestId] = useState(randomUUID);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const { remote } = source;
  // Neither choice works yet, so none is selected and the way to the setting shows.
  const noCode = remote === null && !source.snapshots;
  const kind = pickedKind ?? (remote === null && source.snapshots ? "local" : "remote");
  const change = (next: Partial<OpenKrittScanConfiguration>) =>
    setConfiguration((current) => ({ ...current, ...next }));
  const provider = catalog.modelProviders.find(({ id }) => id === configuration.providerId);
  const ready =
    configuration.workflowId !== "" &&
    configuration.severityRankerId !== "" &&
    configuration.providerId !== "" &&
    configuration.modelId.trim() !== "" &&
    configuration.postScriptIds.length > 0 &&
    (kind === "remote" ? remote !== null && !remote.unpushed : preview !== null);

  const review = async () => {
    setBusy(true);
    setProblem(null);
    const result = await previewSnapshot({ environmentId, input: { projectId } });
    setBusy(false);
    if (result._tag === "Success") setPreview(result.value);
    else setProblem(atomCommandFailureMessage(result, m));
  };

  const start = async () => {
    const extra = parseScanExtra(extraText);
    if (extra === null) return setProblem(gt`Write each extra value as name=value.`);
    setBusy(true);
    setProblem(null);
    let snapshotId = snapshot?.digest === preview?.manifestDigest ? snapshot?.id : undefined;
    if (kind === "local" && preview !== null && snapshotId === undefined) {
      const created = await createSnapshot({
        environmentId,
        input: { projectId, manifestDigest: preview.manifestDigest },
      });
      if (created._tag === "Failure") {
        setBusy(false);
        setPreview(null);
        return setProblem(atomCommandFailureMessage(created, m));
      }
      snapshotId = created.value.snapshotId;
      setSnapshot({ digest: preview.manifestDigest, id: snapshotId });
    }
    const chosen =
      kind === "remote"
        ? remote && { kind, repoFull: remote.repoFull, commitSha: remote.commitSha }
        : snapshotId === undefined
          ? null
          : { kind, snapshotId };
    if (chosen === null) return setBusy(false);
    const { scope, extra: _, ...rest } = configuration;
    const result = await launch({
      environmentId,
      input: {
        requestId,
        projectId,
        source: chosen,
        configuration: {
          ...rest,
          modelId: rest.modelId.trim(),
          ...(scope === undefined || scope.trim() === "" ? {} : { scope: scope.trim() }),
          ...(Object.keys(extra).length === 0 ? {} : { extra }),
        },
        ...(rescanOf === null ? {} : { rescanOf: rescanOf.runId }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    onLaunched();
    void navigate({
      to: "/security",
      search: { env: environmentId, project: projectId, scan: result.value.runId },
    });
  };

  return (
    <div className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium">
          <T>Code to scan</T>
        </legend>
        <RadioGroup
          value={noCode ? null : kind}
          onValueChange={(value) => setPickedKind(value === "local" ? "local" : "remote")}
        >
          <label className="flex items-start gap-2 text-sm">
            <Radio value="remote" className="mt-0.5" disabled={remote === null} />
            <span className="min-w-0 wrap-anywhere">
              {remote === null ? (
                <T>The newest commit. The project needs a GitHub remote for this.</T>
              ) : (
                <T>
                  Commit <Var>{remote.commitSha.slice(0, 7)}</Var> of <Var>{remote.repoFull}</Var>
                </T>
              )}
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <Radio value="local" className="mt-0.5" disabled={!source.snapshots} />
            <span>
              {source.snapshots ? (
                <T>A copy of the files as they are now</T>
              ) : (
                <T>
                  A copy of the files as they are now. Set a folder for snapshots in the settings
                  first.
                </T>
              )}
            </span>
          </label>
        </RadioGroup>
        {source.snapshots ? null : (
          <Button
            size="sm"
            variant="outline"
            render={
              <Link
                to="/settings/agent-integrations"
                search={{ machine: environmentId }}
                hash="open-kritt"
              />
            }
          >
            <SettingsIcon />
            <T>Set a snapshot folder</T>
          </Button>
        )}
        {kind === "remote" && remote !== null && remote.unpushed ? (
          <p className="text-sm text-warning-foreground">
            <T>
              This commit is not on GitHub. Push it first, because Open Kritt gets it from there.
            </T>
          </p>
        ) : null}
        {kind === "remote" && remote !== null && remote.dirty ? (
          <p className="text-sm text-warning-foreground">
            <T>The project has changes that are not in the commit. The scan does not see them.</T>
          </p>
        ) : null}
        {kind === "local" ? (
          <SnapshotReview preview={preview} busy={busy} onReview={() => void review()} />
        ) : null}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <CatalogSelect
          id="scan-workflow"
          label={gt({ context: "steps of a security scan" })`Workflow`}
          items={catalog.workflows}
          value={configuration.workflowId}
          onChange={(workflowId) => change({ workflowId })}
        />
        <CatalogSelect
          id="scan-ranker"
          label={gt`Rules for the severity`}
          items={catalog.severityRankers}
          value={configuration.severityRankerId}
          onChange={(severityRankerId) => change({ severityRankerId })}
        />
        <CatalogSelect
          id="scan-provider"
          label={gt`Model provider of Open Kritt`}
          items={catalog.modelProviders}
          value={configuration.providerId}
          onChange={(providerId) => {
            const next = catalog.modelProviders.find(({ id }) => id === providerId);
            setConfiguration(({ harness: _, ...current }) => ({
              ...current,
              providerId,
              modelId: next?.models[0]?.id ?? "",
            }));
          }}
        />
        <Field label={gt`Model`} htmlFor="scan-model">
          <Input
            id="scan-model"
            size="sm"
            dir="ltr"
            spellCheck={false}
            list="scan-models"
            placeholder={gt`Enter the name of a model`}
            value={configuration.modelId}
            onChange={(event) => change({ modelId: event.target.value })}
          />
          <datalist id="scan-models">
            {provider?.models.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </datalist>
        </Field>
        <Field label={gt({ context: "how long a model thinks" })`Thinking`} htmlFor="scan-effort">
          <Select
            value={configuration.thinkingEffort}
            onValueChange={(thinkingEffort) => {
              if (thinkingEffort !== null) change({ thinkingEffort });
            }}
          >
            <SelectTrigger size="sm" id="scan-effort">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {OpenKrittThinkingEffort.literals.map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <Field label={gt`Agent program`} htmlFor="scan-harness">
          <Select<Harness | "auto">
            value={configuration.harness ?? "auto"}
            onValueChange={(value) =>
              setConfiguration(({ harness: _, ...current }) =>
                value === null || value === "auto" ? current : { ...current, harness: value },
              )
            }
          >
            <SelectTrigger size="sm" id="scan-harness">
              <SelectValue>
                {configuration.harness === undefined
                  ? gt({ context: "the app picks a program" })`Automatic`
                  : HARNESSES[configuration.harness]}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="auto">
                {gt({ context: "the app picks a program" })`Automatic`}
              </SelectItem>
              {Object.entries(HARNESSES).map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <Field label={gt`Jobs at the same time`} htmlFor="scan-jobs">
          <NumberField
            id="scan-jobs"
            size="sm"
            className="w-32"
            min={1}
            max={64}
            value={configuration.jobLimit}
            onValueChange={(value) => {
              if (value !== null) change({ jobLimit: Math.round(value) });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Fewer jobs`} />
              <NumberFieldInput />
              <NumberFieldIncrement aria-label={gt`More jobs`} />
            </NumberFieldGroup>
          </NumberField>
        </Field>
        <Field label={gt`Only this part of the project`} htmlFor="scan-scope">
          <Input
            id="scan-scope"
            size="sm"
            dir="ltr"
            spellCheck={false}
            placeholder={gt`Everything`}
            value={configuration.scope ?? ""}
            onChange={(event) => change({ scope: event.target.value })}
          />
        </Field>
      </div>
      <CatalogChecks
        label={gt`Checks after the scan`}
        items={catalog.postScripts}
        value={configuration.postScriptIds}
        onChange={(postScriptIds) => change({ postScriptIds })}
      />
      {catalog.agentSkills.length === 0 ? null : (
        <CatalogChecks
          label={gt`Skills`}
          items={catalog.agentSkills}
          value={configuration.agentSkillIds}
          onChange={(agentSkillIds) => change({ agentSkillIds })}
        />
      )}
      <Field
        label={gt`Extra values for the workflow, one name=value on each line`}
        htmlFor="scan-extra"
      >
        <div className="font-mono">
          <Textarea
            id="scan-extra"
            size="sm"
            rows={2}
            dir="ltr"
            spellCheck={false}
            value={extraText}
            onChange={(event) => setExtraText(event.target.value)}
          />
        </div>
      </Field>
      <p className="text-xs text-muted-foreground">
        <T>
          Open Kritt sends the code to its model provider and uses the account that is set up there.
          A scan can take hours and cost money.
        </T>
      </p>
      {problem === null ? null : (
        <p className="text-sm text-destructive-foreground" role="alert">
          {problem}
        </p>
      )}
      <Button size="sm" disabled={busy || !mayLaunch || !ready} onClick={() => void start()}>
        <ShieldIcon />
        {busy ? <T>Please wait…</T> : <T>Start scan</T>}
      </Button>
    </div>
  );
}

function SnapshotReview({
  preview,
  busy,
  onReview,
}: {
  readonly preview: OpenKrittSnapshotPreview | null;
  readonly busy: boolean;
  readonly onReview: () => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="text-sm text-muted-foreground">
        {preview === null ? (
          <T>Look at the files before they are copied. Files that look private are left out.</T>
        ) : (
          <T>
            Files to copy: <Var>{preview.fileCount}</Var>. Left out:{" "}
            <Var>{preview.excludedPaths.length}</Var>. When you start the scan, exactly these files
            are copied and sent.
          </T>
        )}
      </p>
      {preview === null ? null : (
        <div className="grid gap-3 sm:grid-cols-2">
          <PathList title={gt`Files to copy`} paths={preview.includedPaths} />
          <PathList title={gt`Left out`} paths={preview.excludedPaths} />
        </div>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={onReview}>
        <FolderSearchIcon />
        {preview === null ? <T>Look at the files</T> : <T>Look again</T>}
      </Button>
    </div>
  );
}

/** A project can have 50,000 files, and nobody reads more than this. */
const SHOWN_PATHS = 500;

function PathList({
  title,
  paths,
}: {
  readonly title: string;
  readonly paths: ReadonlyArray<string>;
}) {
  if (paths.length === 0) return null;
  return (
    <div className="min-w-0 space-y-1">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      <ul
        dir="ltr"
        className="max-h-60 overflow-y-auto rounded-md border bg-muted/30 p-2 font-mono text-xs wrap-anywhere"
      >
        {paths.slice(0, SHOWN_PATHS).map((path) => (
          <li key={path}>{path}</li>
        ))}
        {paths.length > SHOWN_PATHS ? (
          <li className="font-sans text-muted-foreground">
            <T>
              And <Var>{paths.length - SHOWN_PATHS}</Var> more
            </T>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function CatalogSelect({
  id,
  label,
  items,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly items: ReadonlyArray<OpenKrittCatalogItem>;
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const gt = useGT();
  return (
    <Field label={label} htmlFor={id}>
      <Select
        value={value === "" ? null : value}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger size="sm" id={id}>
          <SelectValue placeholder={gt`Open Kritt has none`}>
            {items.find((item) => item.id === value)?.name}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {items.map((item) => (
            <SelectItem key={item.id} value={item.id} label={item.name}>
              <span className="block truncate">{item.name}</span>
              {item.description === undefined ? null : (
                <span className="block max-w-96 truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              )}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </Field>
  );
}

function CatalogChecks({
  label,
  items,
  value,
  onChange,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<OpenKrittCatalogItem>;
  readonly value: ReadonlyArray<string>;
  readonly onChange: (ids: ReadonlyArray<string>) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      {items.map(({ id, name, description }) => (
        <label key={id} className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={value.includes(id)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, id] : value.filter((other) => other !== id))
            }
          />
          <span className="min-w-0">
            <span className="block wrap-anywhere">{name}</span>
            {description === undefined ? null : (
              <span className="line-clamp-2 text-xs text-muted-foreground">{description}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
