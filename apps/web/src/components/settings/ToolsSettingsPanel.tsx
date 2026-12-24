import { canKeepMcpSecrets } from "@notcodex/shared/serverSettings";
import { useRef, useState } from "react";
import { CheckIcon, PlusIcon, WrenchIcon, XIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  type EnvironmentId,
  McpServerConfig,
  McpServerName,
  type McpServers,
  type ProviderInstanceEnvironmentVariable as Variable,
} from "@notcodex/contracts";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type Save = (name: string, server: McpServerConfig | null) => Promise<void>;
const validName = Schema.is(McpServerName);
const validConfig = Schema.is(McpServerConfig);

function ServerForm({
  servers,
  initialName,
  onSave,
  onCancel,
}: {
  servers: McpServers;
  initialName: string;
  onSave: Save;
  onCancel: () => void;
}) {
  const [initial] = useState(() => servers[initialName]);
  const source = initial?.transport;
  const [name, setName] = useState(initialName);
  const [type, setType] = useState(source?.type ?? "stdio");
  const [command, setCommand] = useState(source?.type === "stdio" ? source.command : "");
  const [args, setArgs] = useState(source?.type === "stdio" ? source.args.join("\n") : "");
  const [url, setUrl] = useState(source?.type === "http" ? source.url : "");
  const rows = (values: readonly Variable[]) => values.map((item, index) => ({ id: index, item }));
  const [envRows, setEnv] = useState(() => rows(source?.type === "stdio" ? source.env : []));
  const [headerRows, setHeaders] = useState(() =>
    rows(source?.type === "http" ? source.headers : []),
  );
  const nextId = useRef(Math.max(envRows.length, headerRows.length));
  const [error, setError] = useState("");
  const http = type === "http";
  const variables = http ? headerRows : envRows;
  const setVariables = http ? setHeaders : setEnv;
  const label = http ? "header" : "variable";
  const update = (index: number, item: Variable) =>
    setVariables(variables.map((v, i) => (i === index ? { ...v, item } : v)));
  const submit = () => {
    const key = name.trim();
    if (key === "notcodex" || key === "notcodex-direct")
      return setError("Not Codex uses this name. Choose a different server name.");
    if (!validName(key))
      return setError(
        "Use a lowercase letter first. Use up to 48 lowercase letters, numbers, hyphens or underscores. Choose an unreserved name.",
      );
    if (!initialName && Object.hasOwn(servers, key))
      return setError("This name is already in use.");
    const transport = http
      ? { type: "http" as const, url: url.trim(), headers: headerRows.map((row) => row.item) }
      : {
          type: "stdio" as const,
          command: command.trim(),
          args: args ? args.split("\n") : [],
          env: envRows.map((row) => row.item),
        };
    const config = { enabled: initial?.enabled ?? true, transport };
    if (http) {
      try {
        const dest = new URL(url);
        if (!["http:", "https:"].includes(dest.protocol) || dest.username || dest.password)
          throw new Error();
      } catch {
        return setError("Enter an HTTP or HTTPS URL without login details.");
      }
    } else if (!command.trim()) return setError("Enter a command.");
    if (!validConfig(config))
      return setError("Check the names and values. Each name must be unique.");
    if (!canKeepMcpSecrets(source, transport))
      return setError("Enter the saved secrets again for the new destination.");
    void onSave(key, config);
  };
  return (
    <form
      className="space-y-4 border-t p-4 text-xs"
      onChange={() => setError("")}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 flex-1 gap-1.5">
          Server name
          <Input
            autoFocus={!initialName}
            disabled={!!initialName}
            value={name}
            placeholder="devtools"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="flex gap-1">
          {(["stdio", "http"] as const).map((id) => (
            <Button
              type="button"
              key={id}
              size="sm"
              variant={type === id ? "default" : "outline"}
              aria-pressed={type === id}
              onClick={() => {
                setType(id);
                setError("");
              }}
            >
              {id === "http" ? "HTTP" : "Command"}
            </Button>
          ))}
        </div>
      </div>
      {http ? (
        <label className="grid gap-1.5">
          Server URL
          <Input
            placeholder="https://example.org/mcp"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
      ) : (
        <>
          <label className="grid gap-1.5">
            Command
            <Input
              placeholder="node"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label className="grid gap-1.5">
            Arguments, one per line
            <Textarea
              rows={3}
              placeholder="/path/to/server.js"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
          <p className="text-muted-foreground">
            Use only trusted commands. The selected device runs them when an agent session starts.
          </p>
        </>
      )}
      {variables.map(({ item, id }, index) => (
        <div key={id} className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-24 flex-1"
            aria-label={label + " name"}
            value={item.name}
            placeholder={http ? "Authorization" : "API_KEY"}
            onChange={(e) =>
              update(index, { name: e.target.value, value: item.value, sensitive: item.sensitive })
            }
          />
          <Input
            className="min-w-24 flex-1"
            aria-label={label + " value"}
            type={item.sensitive ? "password" : "text"}
            autoComplete="off"
            value={item.value}
            placeholder={item.valueRedacted ? "Saved secret" : "Value"}
            onChange={(e) =>
              update(index, { name: item.name, value: e.target.value, sensitive: item.sensitive })
            }
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={item.sensitive}
              onChange={(e) =>
                update(index, { name: item.name, value: item.value, sensitive: e.target.checked })
              }
            />
            Secret
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={"Remove " + label}
            onClick={() => setVariables(variables.filter((_, i) => i !== index))}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          setVariables([
            ...variables,
            { id: nextId.current++, item: { name: "", value: "", sensitive: true } },
          ])
        }
      >
        <PlusIcon className="size-3.5" />
        Add {label}
      </Button>
      {error ? (
        <p role="alert" className="text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit">
          <CheckIcon className="size-3.5" />
          Save server
        </Button>
      </div>
    </form>
  );
}

export function ToolsSettingsPanel({
  environmentId,
  environmentLabel,
  readOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly?: boolean;
}) {
  const servers = useEnvironmentSettings(environmentId, (s) => s.mcpServers);
  const save = useAtomCommand(serverEnvironment.updateSettings, "MCP server settings");
  const [edit, setEdit] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const change: Save = async (name, server) => {
    if (readOnly || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await save({
        environmentId,
        input: { patch: { mcpServers: { [name]: server } } },
      });
      if (result._tag === "Success") {
        setEdit(null);
        setRemove(null);
      } else setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const locked = busy || readOnly || edit !== null;
  return (
    <SettingsSection title="MCP servers" icon={<WrenchIcon className="size-3.5" />}>
      <SettingsRow
        title={environmentLabel}
        description={
          "New agent sessions can use these servers alongside Not Codex tools. " +
          (readOnly ? "You have read-only access." : "Provider configuration files stay unchanged.")
        }
        control={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setEdit("");
              setRemove(null);
            }}
            disabled={locked}
          >
            <PlusIcon className="size-3.5" />
            Add server
          </Button>
        }
      />
      {Object.entries(servers).map(([name, server]) => (
        <SettingsRow
          key={name}
          title={name}
          description={server.transport.type === "http" ? "HTTP" : "Command"}
          control={
            <div className="flex flex-wrap items-center gap-2">
              {remove === name ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => setRemove(null)}
                  >
                    Cancel
                  </Button>
                  <Button size="sm" disabled={locked} onClick={() => void change(name, null)}>
                    Confirm removal
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() => {
                      setRemove(null);
                      setEdit(name);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    onClick={() => setRemove(name)}
                  >
                    Remove
                  </Button>
                  <Switch
                    aria-label={"Enable " + name}
                    checked={server.enabled}
                    disabled={locked}
                    onCheckedChange={(checked) =>
                      void change(name, { ...server, enabled: checked })
                    }
                  />
                </>
              )}
            </div>
          }
        />
      ))}
      {edit !== null && !readOnly ? (
        <fieldset disabled={busy}>
          <ServerForm
            key={edit}
            initialName={edit}
            servers={servers}
            onSave={change}
            onCancel={() => setEdit(null)}
          />
        </fieldset>
      ) : null}
      {failed ? (
        <p className="p-4 text-sm text-destructive-foreground" role="alert">
          Could not save the server settings.
        </p>
      ) : null}
    </SettingsSection>
  );
}
