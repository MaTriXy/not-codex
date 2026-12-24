import { searchableSetting } from "./settingsSearch";
import { useAtomValue } from "@effect/atom-react";
import { useProjects, useThreadShellsForProjectRefs } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import {
  canKeepMcpSecrets,
  resolveMcpSettings,
  resolveDisabledSkills,
} from "@notcodex/shared/serverSettings";
import { hasAgentMcpServer, suggestMcpServerName } from "./agentMcpImports";
import { useRef, useState } from "react";
import { CheckIcon, PlusIcon, WrenchIcon, XIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  type AgentMcpServer,
  type EnvironmentId,
  McpServerConfig,
  SkillName,
  type SkillSwitch,
  type ProjectId,
  type ThreadToolOverrides,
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
const quoteArgument = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const validSkill = Schema.is(SkillName);
const validName = Schema.is(McpServerName);
const validConfig = Schema.is(McpServerConfig);

function ServerForm({
  servers,
  initialName,
  imported,
  inherited,
  onSave,
  onCancel,
}: {
  servers: McpServers;
  initialName: string;
  imported: AgentMcpServer | null;
  inherited: boolean;
  onSave: Save;
  onCancel: () => void;
}) {
  const [initial] = useState(() =>
    imported?.transport
      ? { transport: imported.transport, enabled: imported.sources.some((s) => !s.disabled) }
      : servers[initialName],
  );
  const source = initial?.transport;
  const [name, setName] = useState(() =>
    imported ? suggestMcpServerName(imported.name, new Set(Object.keys(servers))) : initialName,
  );
  const [type, setType] = useState(source?.type ?? "stdio");
  const [onDemand, setOnDemand] = useState(
    source?.type === "stdio" && !imported ? !!source.onDemand : true,
  );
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
          ...(onDemand ? { onDemand: true } : {}),
          args:
            source?.type === "stdio" && args === source.args.join("\n")
              ? source.args
              : args
                ? args.split("\n")
                : [],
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
    if (imported && variables.some(({ item }) => item.sensitive && !item.value))
      return setError("Enter the missing secrets or remove those fields.");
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
      {imported && (
        <div className="space-y-1 break-words text-muted-foreground">
          <p>Review {imported.name} before saving. The original agent files stay unchanged.</p>
          {!initial?.enabled && <p>This server will stay off until you switch it on.</p>}
          {imported.valuesToEnter.length > 0 && (
            <p>Enter again — {imported.valuesToEnter.join(", ")}</p>
          )}
          {imported.dropped.length > 0 && <p>Omitted settings — {imported.dropped.join(", ")}</p>}
        </div>
      )}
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
          <div className="flex items-center gap-2">
            <Switch aria-label="Start on demand" checked={onDemand} onCheckedChange={setOnDemand} />
            Start on demand
          </div>
          <p className="text-muted-foreground">
            Use only trusted commands.{" "}
            {onDemand
              ? "Not Codex starts the command to discover tools. Later sessions can reuse the tool list until the first call."
              : "The agent starts this command with each session."}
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

function AgentImports({
  environmentId,
  servers,
  onReview,
  locked,
}: {
  environmentId: EnvironmentId;
  servers: McpServers;
  onReview: (candidate: AgentMcpServer) => void;
  locked: boolean;
}) {
  const discover = useAtomCommand(serverEnvironment.agentMcpServers, "Read agent tools");
  const [items, setItems] = useState<readonly AgentMcpServer[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [agent, setAgent] = useState("");
  const load = async () => {
    setLoading(true);
    setError(false);
    try {
      const result = await discover({ environmentId, input: {} });
      if (result._tag === "Success") {
        setItems(result.value.servers);
        setAgent("");
      } else setError(true);
    } finally {
      setLoading(false);
    }
  };
  const agents = [...new Set(items?.flatMap((item) => item.sources.map((s) => s.agent)))];
  return (
    <div className="space-y-2 pb-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={locked || loading}
          onClick={() => void load()}
        >
          {loading
            ? "Reading agent files…"
            : items
              ? "Refresh agent servers"
              : "Import from agents"}
        </Button>
        {items && (
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={() => {
              setItems(null);
              setAgent("");
              setError(false);
            }}
          >
            Hide
          </Button>
        )}
        {agents.length > 1 && (
          <select
            aria-label="Filter by agent"
            className="rounded-md border bg-background p-1.5"
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
          >
            <option value="">All agents</option>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        )}
      </div>
      {error && <p role="alert">Could not read agent settings on this device.</p>}
      {items?.length === 0 && <p>No servers found in readable agent files.</p>}
      {items && items.length > 0 && (
        <div className="max-h-72 divide-y overflow-y-auto rounded-lg border">
          {items.map((item) => {
            if (agent && !item.sources.some((s) => s.agent === agent)) return null;
            const added = hasAgentMcpServer(item, servers);
            const t = item.transport;
            return (
              <div
                className="flex items-center justify-between gap-2 p-3"
                key={[item.name, item.sources[0]?.file, item.sources[0]?.project].join("\0")}
              >
                <div className="min-w-0 space-y-1 break-all">
                  <strong>{item.name}</strong>
                  {item.sources.map((s) => (
                    <p className="text-muted-foreground" key={[s.file, s.project].join("\0")}>
                      {[s.agent, s.file, s.project, s.disabled ? "Off" : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ))}
                  {t && (
                    <p className="font-mono">
                      {t.type === "http"
                        ? t.url
                        : [t.command, ...t.args]
                            .map((arg) => (!arg || /[\s"\\]/.test(arg) ? quoteArgument(arg) : arg))
                            .join(" ")}
                    </p>
                  )}
                </div>
                {!t ? (
                  <span>{item.unsupported === "sse" ? "SSE unavailable" : "Add manually"}</span>
                ) : added ? (
                  <span>Added</span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked || loading}
                    aria-label={"Review " + item.name}
                    onClick={() => onReview(item)}
                  >
                    Review
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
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
  const save = useAtomCommand(serverEnvironment.updateSettings, "Tool settings");
  const updateThread = useAtomCommand(threadEnvironment.updateMetadata, "Thread tools");
  const [editor, setEditor] = useState<string | AgentMcpServer | null>(null);
  const edit = typeof editor === "string" || editor === null ? editor : "";
  const imported = typeof editor === "object" ? editor : null;
  const [remove, setRemove] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const missing = Boolean((projectKey && !project) || (threadKey && !thread));
  const persistChange = async (persist: () => Promise<{ readonly _tag: string }>) => {
    if (readOnly || busy || missing) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await persist();
      if (result._tag === "Success") {
        setEditor(null);
        setRemove(null);
      } else setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const change = (name: string, server: McpServerProjectOverride | null) =>
    persistChange(async () => {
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
    });
  const changeSkill = (setSkill: SkillSwitch) =>
    persistChange(async () =>
      thread
        ? updateThread({ environmentId, input: { threadId: thread.id, setSkill } })
        : save({
            environmentId,
            input: {
              patch: { setSkill: { ...setSkill, ...(project ? { projectId: project.id } : {}) } },
            },
          }),
    );
  const locked = busy || readOnly || edit !== null || missing;
  const selectStyle =
    "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20";
  const selectThread = (id: string) => {
    setThread(id);
    setRemove(null);
    setFailed(false);
  };
  return (
    <div className="space-y-6">
      <SettingsSection
        {...searchableSetting("mcp-servers")}
        icon={<WrenchIcon className="size-3.5" />}
      >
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
                  setEditor("");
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
          {!readOnly && !thread && !missing && edit === null && (
            <AgentImports
              key={environmentId}
              environmentId={environmentId}
              servers={servers}
              locked={locked}
              onReview={(item) => {
                setEditor(item);
                setRemove(null);
              }}
            />
          )}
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
                description={
                  source +
                  " · " +
                  (server.transport.type === "http"
                    ? "HTTP"
                    : server.transport.onDemand
                      ? "Command · On demand"
                      : "Command · With session")
                }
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
                              setEditor(name);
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
              imported={imported}
              inherited={!!project && !projectServers?.[edit]?.transport}
              servers={servers}
              onSave={change}
              onCancel={() => setEditor(null)}
            />
          </fieldset>
        ) : null}
        {failed ? (
          <p role="alert" className="p-4 text-sm text-destructive-foreground">
            Could not save the tool settings.
          </p>
        ) : null}
      </SettingsSection>
      {!missing ? (
        <SkillSettings
          environmentId={environmentId}
          projectId={project?.id ?? null}
          thread={thread ? (thread.toolOverrides ?? {}) : undefined}
          locked={locked}
          change={changeSkill}
        />
      ) : null}
    </div>
  );
}

function SkillSettings({
  environmentId,
  projectId,
  thread,
  locked,
  change,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  thread: ThreadToolOverrides | undefined;
  locked: boolean;
  change: (patch: SkillSwitch) => Promise<void>;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useEnvironmentSettings(environmentId);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  const project = projectId === null ? undefined : settings.projectSettingsOverrides[projectId];
  const scope = thread ? "thread" : projectId ? "project" : "device";
  const key = query.trim().toLowerCase();
  const names = new Map<string, string>();
  const add = (name: string) => names.set(name.toLowerCase(), name);
  settings.disabledSkills.forEach(add);
  const projectNames = Object.keys(project?.disabledSkills ?? {});
  const threadNames = Object.keys(thread?.skills ?? {});
  projectNames.forEach(add);
  threadNames.forEach(add);
  for (const provider of config?.providers ?? []) {
    for (const skill of provider.skills) if (validSkill(skill.name)) add(skill.name);
  }
  const off = new Set(
    resolveDisabledSkills(settings, projectId, thread).map((name) => name.toLowerCase()),
  );
  const own = new Set((thread ? threadNames : projectNames).map((name) => name.toLowerCase()));
  const matches = [...names.keys()]
    .filter((name) => name.includes(key))
    .sort((a, b) => Number(off.has(b)) - Number(off.has(a)) || a.localeCompare(b));
  const custom = !!key && !names.has(key) && validSkill(query.trim());
  return (
    <SettingsSection {...searchableSetting("skills")}>
      <SettingsRow
        title={"Skills for this " + scope}
        description="Switch a skill by name across providers. Codex, Claude and OpenCode also apply these switches to agent sessions."
      >
        <div className="flex items-center gap-2 py-3">
          <Input
            aria-label="Find a skill"
            placeholder="Search or enter a skill name"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(20);
            }}
          />
          {custom ? (
            <Button
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={() => void change({ name: query.trim(), enabled: false })}
            >
              Disable by name
            </Button>
          ) : null}
        </div>
      </SettingsRow>
      {matches.slice(0, limit).map((id) => {
        const name = names.get(id)!;
        return (
          <SettingsRow
            key={id}
            title={<span className="break-all">{name}</span>}
            description={
              own.has(id) ? "Set for this " + scope : projectId ? "Inherited" : "Device default"
            }
            control={
              <div className="flex items-center gap-2">
                {own.has(id) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked}
                    aria-label={"Reset skill " + name}
                    onClick={() => void change({ name, enabled: null })}
                  >
                    Reset
                  </Button>
                ) : null}
                <Switch
                  aria-label={"Enable skill " + name}
                  checked={!off.has(id)}
                  disabled={locked}
                  onCheckedChange={(enabled) => void change({ name, enabled })}
                />
              </div>
            }
          />
        );
      })}
      {matches.length > limit ? (
        <div className="p-3">
          <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 20)}>
            Show more skills
          </Button>
        </div>
      ) : null}
      {!matches.length && !custom ? (
        <p className="p-4 text-xs text-muted-foreground">
          {key
            ? "Enter an exact skill name without wildcards."
            : "No skills found. Enter a skill name to disable it."}
        </p>
      ) : null}
    </SettingsSection>
  );
}
