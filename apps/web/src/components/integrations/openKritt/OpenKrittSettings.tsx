import { useAtomValue } from "@effect/atom-react";
import { isLocalKrittAddress } from "@notcodex/client-runtime/integrations/openKritt";
import { atomCommandFailureMessage } from "@notcodex/client-runtime/state/runtime";
import type { EnvironmentId } from "@notcodex/contracts/baseSchemas";
import type { IntegrationDescriptor } from "@notcodex/contracts/integrations/base";
import {
  OPEN_KRITT_POLL_SECONDS,
  type OpenKrittSettings as Settings,
  type OpenKrittStatus,
} from "@notcodex/contracts/integrations/openKritt";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { RefreshCwIcon, ShieldIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsLoadingNotice, SettingsSection } from "../../settings/settingsLayout";
import { useSearchableSetting } from "../../settings/settingsSearch";
import { Badge } from "../../ui/badge";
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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Field } from "../Field";
import { integrationEnvironment } from "../state";
import { HEALTH } from "./openKritt.logic";
import { openKrittEnvironment } from "./state";

export function OpenKrittSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly integration: IntegrationDescriptor;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const status = useEnvironmentQuery(openKrittEnvironment.status({ environmentId, input: {} }));
  const health = status.data === null ? null : HEALTH[status.data.health];
  return (
    <SettingsSection
      {...setting("open-kritt")}
      // A link to this section scrolls when the id appears, so it waits for the full height.
      id={status.data === null && status.error === null ? undefined : "open-kritt"}
      titleAction={
        health === null ? null : (
          <Badge variant={health.badge} size="sm" className="ms-1">
            {m(health.label)}
          </Badge>
        )
      }
      description={gt`Scan a project for security problems with an Open Kritt server that you run. Open Kritt is a separate program and is not part of this app.`}
      headerAction={
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/security" search={{ env: environmentId }} />}
        >
          <ShieldIcon />
          <T context="open the page with the security scans">Open Security</T>
        </Button>
      }
    >
      {status.data === null ? (
        status.error === null ? (
          <SettingsLoadingNotice />
        ) : (
          <p className="p-3 text-sm text-destructive-foreground sm:p-4" role="alert">
            {status.error}
          </p>
        )
      ) : (
        <SettingsForm environmentId={environmentId} status={status.data} refresh={status.refresh} />
      )}
    </SettingsSection>
  );
}

function SettingsForm({
  environmentId,
  status,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: OpenKrittStatus;
  readonly refresh: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const mayChange = useAtomValue(openKrittEnvironment.configure.permissionAtom(environmentId));
  // The sidebar shows Security while Open Kritt is on.
  const { refresh: refreshIntegrations } = useEnvironmentQuery(
    integrationEnvironment.list({ environmentId, input: {} }),
  );
  const configure = useAtomCommand(openKrittEnvironment.configure, { reportFailure: false });
  const testConnection = useAtomCommand(openKrittEnvironment.testConnection, {
    reportFailure: false,
  });
  // Only what the person changed, so that a new status never overwrites it.
  const [changes, setChanges] = useState<Partial<Settings>>({});
  const [addressText, setAddressText] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const draft: Settings = { ...status.settings, ...changes };
  const change = (next: Partial<Settings>) => setChanges((current) => ({ ...current, ...next }));
  const remote = draft.serverUrl.trim() !== "" && !isLocalKrittAddress(draft.serverUrl);
  const asksTrust =
    remote &&
    draft.enabled &&
    (!status.settings.enabled || draft.serverUrl !== status.settings.serverUrl);
  const dirty = Object.keys(changes).length > 0 || addressText !== null || token !== "";

  const save = async (removesToken = false) => {
    setBusy(true);
    setProblem(null);
    const result = await configure({
      environmentId,
      input: {
        settings: {
          ...changes,
          ...(addressText === null
            ? {}
            : { allowedPrivateAddresses: addressText.split(/[\s,]+/).filter(Boolean) }),
        },
        ...(removesToken ? { token: "" } : token === "" ? {} : { token }),
        ...(asksTrust ? { acknowledgeRemoteServer: trusted } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") return setProblem(atomCommandFailureMessage(result, m));
    setChanges({});
    setAddressText(null);
    setToken("");
    setTrusted(false);
    refresh();
    refreshIntegrations();
  };
  const test = async () => {
    setBusy(true);
    setProblem(null);
    const result = await testConnection({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Failure") setProblem(atomCommandFailureMessage(result, m));
    refresh();
  };

  return (
    <div className="space-y-4 p-3 sm:p-4">
      <label className="flex items-center gap-3 text-sm">
        <Switch
          checked={draft.enabled}
          disabled={!mayChange}
          onCheckedChange={(enabled) => change({ enabled })}
        />
        <T>Use Open Kritt</T>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={gt`Address of the server`} htmlFor="open-kritt-url">
          <Input
            id="open-kritt-url"
            size="sm"
            dir="ltr"
            spellCheck={false}
            placeholder="http://localhost:3000"
            value={draft.serverUrl}
            onChange={(event) => change({ serverUrl: event.target.value })}
          />
        </Field>
        <Field label={gt`Sign-in`} htmlFor="open-kritt-auth">
          <Select
            value={draft.authMode}
            onValueChange={(authMode) => {
              if (authMode !== null) change({ authMode });
            }}
          >
            <SelectTrigger size="sm" id="open-kritt-auth">
              <SelectValue>
                {draft.authMode === "none" ? gt`No sign-in` : gt`Access token`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="none">{gt`No sign-in`}</SelectItem>
              <SelectItem value="bearer">{gt`Access token`}</SelectItem>
            </SelectPopup>
          </Select>
        </Field>
        {draft.authMode === "bearer" ? (
          <Field label={gt`Access token`} htmlFor="open-kritt-token">
            <Input
              id="open-kritt-token"
              size="sm"
              type="password"
              autoComplete="off"
              placeholder={status.tokenConfigured ? gt`Saved. Enter a new one to replace it.` : ""}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </Field>
        ) : null}
        <Field label={gt`Private addresses to allow`} htmlFor="open-kritt-private">
          <Input
            id="open-kritt-private"
            size="sm"
            dir="ltr"
            spellCheck={false}
            placeholder="192.168.1.20, 10.0.0.0/24"
            value={addressText ?? draft.allowedPrivateAddresses.join(", ")}
            onChange={(event) => setAddressText(event.target.value)}
          />
        </Field>
        <Field label={gt`Folder for snapshots`} htmlFor="open-kritt-snapshots">
          <Input
            id="open-kritt-snapshots"
            size="sm"
            dir="ltr"
            spellCheck={false}
            placeholder="/srv/open-kritt/local"
            value={draft.snapshotRoot ?? ""}
            onChange={(event) =>
              change({ snapshotRoot: event.target.value === "" ? null : event.target.value })
            }
          />
        </Field>
        <Field label={gt`Seconds between checks`} htmlFor="open-kritt-poll">
          <NumberField
            id="open-kritt-poll"
            size="sm"
            className="w-32"
            min={OPEN_KRITT_POLL_SECONDS.minimum}
            max={OPEN_KRITT_POLL_SECONDS.maximum}
            value={draft.pollIntervalSeconds}
            onValueChange={(value) => {
              if (value !== null) change({ pollIntervalSeconds: Math.round(value) });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label={gt`Fewer seconds`} />
              <NumberFieldInput />
              <NumberFieldIncrement aria-label={gt`More seconds`} />
            </NumberFieldGroup>
          </NumberField>
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Snapshots are copies of project files, for code that you did not push. Open Kritt must
          read its local projects from this folder. This app works with Open Kritt{" "}
          <Var>{status.compatibleRelease}</Var>.
        </T>
      </p>
      {status.tokenConfigured && draft.authMode === "none" && !dirty ? (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <T>An access token is still saved.</T>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !mayChange}
            onClick={() => void save(true)}
          >
            <T context="remove the saved access token">Remove it</T>
          </Button>
        </p>
      ) : null}
      {asksTrust ? (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={trusted}
            onCheckedChange={(checked) => setTrusted(checked)}
          />
          <T>This server is on another computer. I trust it with the code that I scan.</T>
        </label>
      ) : null}
      {(problem ?? status.problem) === null ? null : (
        <p className="text-sm text-destructive-foreground" role="alert">
          {problem ?? status.problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || !mayChange || !dirty || (asksTrust && !trusted)}
          onClick={() => void save()}
        >
          <T context="save settings">Save</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !mayChange || dirty || !status.settings.enabled}
          onClick={() => void test()}
        >
          <RefreshCwIcon />
          <T>Test connection</T>
        </Button>
      </div>
    </div>
  );
}
