import { useProjects, useThreadShellsForProjectRefs } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { canKeepMcpSecrets, resolveMcpSettings } from "@notcodex/shared/serverSettings";
import { useRef, useState } from "react";
import { CheckIcon, PlusIcon, WrenchIcon, XIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  type EnvironmentId,
  McpServerConfig,
  McpServerName,
  type McpServers,
  type McpServerProjectOverride,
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
  inherited,
  onSave,
  onCancel,
}: {
  servers: McpServers;
  initialName: string;
  inherited: boolean;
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
    if (!canKeepMcpSecrets(inherited ? undefined : source, transport))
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
  const settings = useEnvironmentSettings(environmentId);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [projectKey, setProject] = useState("");
  const [threadKey, setThread] = useState("");
  const project = projects.find((item) => item.id === projectKey);
  const threads = useThreadShellsForProjectRefs(
    project ? [{ environmentId, projectId: project.id }] : [],
  );
  const thread = threads.find((item) => item.id === threadKey);
  const projectServers = project
    ? settings.projectSettingsOverrides[project.id]?.mcpServers
    : undefined;
  const threadServers = thread?.toolOverrides?.mcpServers;
  const servers = resolveMcpSettings(settings, project?.id ?? null, thread?.toolOverrides);
  const save = useAtomCommand(serverEnvironment.updateSettings, "MCP server settings");
  const updateThread = useAtomCommand(threadEnvironment.updateMetadata, "Thread MCP servers");
  const [edit, setEdit] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const missing = Boolean((projectKey && !project) || (threadKey && !thread));
  const change = async (name: string, server: McpServerProjectOverride | null) => {
    if (readOnly || busy || missing) return;
    setBusy(true);
    setFailed(false);
    try {
      const persist = async () => {
        if (thread) {
          return updateThread({
            environmentId,
            input: {
              threadId: thread.id,
              setMcpServer: { name, enabled: server?.enabled ?? null },
            },
          });
        }
        if (project)
          return save({
            environmentId,
            input: { patch: { setProjectMcpServer: { projectId: project.id, name, server } } },
          });
        if (server && !server.transport) throw new Error("A device server needs a transport");
        const deviceServer = server?.transport
          ? { enabled: server.enabled, transport: server.transport }
          : null;
        return save({ environmentId, input: { patch: { mcpServers: { [name]: deviceServer } } } });
      };
      const result = await persist();
      if (result._tag === "Success") {
        setEdit(null);
        setRemove(null);
      } else setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const locked = busy || readOnly || edit !== null || missing;
  const selectStyle =
    "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20";
  const selectThread = (id: string) => {
    setThread(id);
    setRemove(null);
    setFailed(false);
  };
  return (
    <SettingsSection title="MCP servers" icon={<WrenchIcon className="size-3.5" />}>
      <SettingsRow
        title={environmentLabel}
        description={
          readOnly
            ? "You have read-only access."
            : thread
              ? "Switch servers for this thread. Reset a switch to follow the project."
              : project
                ? "Project settings override this device. Other projects keep their own settings."
                : "Set defaults for this device or select a project to customize its servers."
        }
        control={
          thread || missing ? null : (
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={() => {
                setEdit("");
                setRemove(null);
              }}
            >
              <PlusIcon className="size-3.5" />
              Add server
            </Button>
          )
        }
      >
        <div className="grid gap-3 py-3 sm:grid-cols-2">
          <label className="grid min-w-0 gap-1 text-xs">
            Project
            <select
              aria-label="Project"
              disabled={busy || edit !== null}
              className={selectStyle}
              value={projectKey}
              onChange={(e) => {
                setProject(e.target.value);
                selectThread("");
              }}
            >
              <option value="">Device defaults</option>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {item.workspaceRoot}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs">
            Thread
            <select
              aria-label="Thread"
              disabled={!project || busy || edit !== null}
              className={selectStyle}
              value={threadKey}
              onChange={(e) => selectThread(e.target.value)}
            >
              <option value="">Project defaults</option>
              {threads.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="pb-3 text-xs text-muted-foreground">
          Codex and Claude pick up changes on the next idle turn. Other agents use them in new
          sessions.
        </p>
      </SettingsRow>
      {missing ? (
        <p role="alert" className="p-4 text-sm">
          This selection is no longer available. Choose another project or thread.
        </p>
      ) : null}
      {!missing &&
        Object.entries(servers).map(([name, server]) => {
          const override = projectServers?.[name];
          const inherited = !!project && !override?.transport;
          const ownSwitch = threadServers?.[name] !== undefined;
          const source =
            thread && ownSwitch
              ? "Thread"
              : override?.transport
                ? "Project server"
                : override
                  ? "Project switch"
                  : "Device";
          const reset = thread
            ? ownSwitch
            : project && override && (!override.transport || settings.mcpServers[name]);
          const toggle = (enabled: boolean) =>
            change(name, thread || inherited ? { enabled } : { ...server, enabled });
          return (
            <SettingsRow
              key={name}
              title={name}
              description={source + " · " + (server.transport.type === "http" ? "HTTP" : "Command")}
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
                        {reset ? "Confirm reset" : "Confirm removal"}
                      </Button>
                    </>
                  ) : (
                    <>
                      {!thread ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => {
                            setRemove(null);
                            setEdit(name);
                          }}
                        >
                          {inherited ? "Customize" : "Edit"}
                        </Button>
                      ) : null}
                      {reset ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => {
                            if (thread || inherited) void change(name, null);
                            else setRemove(name);
                          }}
                        >
                          Reset
                        </Button>
                      ) : !thread && !inherited ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => setRemove(name)}
                        >
                          Remove
                        </Button>
                      ) : null}
                      <Switch
                        aria-label={"Enable " + name}
                        checked={server.enabled}
                        disabled={locked}
                        onCheckedChange={(value) => void toggle(value)}
                      />
                    </>
                  )}
                </div>
              }
            />
          );
        })}
      {edit !== null && !readOnly ? (
        <fieldset disabled={busy}>
          <ServerForm
            key={edit}
            initialName={edit}
            inherited={!!project && !projectServers?.[edit]?.transport}
            servers={servers}
            onSave={change}
            onCancel={() => setEdit(null)}
          />
        </fieldset>
      ) : null}
      {failed ? (
        <p role="alert" className="p-4 text-sm text-destructive-foreground">
          Could not save the server settings.
        </p>
      ) : null}
    </SettingsSection>
  );
}
