import { type BackgroundTaskWait, CLAUDE_MCP_TASK_TYPE } from "@notcodex/contracts";

export function isClaudeBackgroundTask(type: unknown): type is "local_bash" | "mcp_task" {
  return type === "local_bash" || type === CLAUDE_MCP_TASK_TYPE;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

interface Task {
  readonly id: string;
  readonly type: "local_bash" | "mcp_task";
  readonly description?: string | undefined;
  readonly parent?: string | undefined;
  readonly toolId?: string | undefined;
}

function remember<T>(entries: Map<string, T>, id: string, value: T, limit: number) {
  entries.delete(id);
  entries.set(id, value);
  if (entries.size > limit) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
}

// One roster per live SDK process. Claude can replace the native session ID
// during init without replacing that process or the commands running in it.
export function makeClaudeBackgroundTasks() {
  const active = new Set<string>();
  const waits = new Map<string, BackgroundTaskWait>();
  const launches = new Map<string, { command: string; parent: string | undefined }>();
  const ended = new Map<string, "terminal" | "notified">();

  const rememberLaunch = (toolId: string, name: string, input: unknown, parent?: string) => {
    if (
      (name !== "Bash" && name !== "Monitor" && name !== "PowerShell") ||
      !input ||
      typeof input !== "object"
    )
      return;
    const command = text(Reflect.get(input, "command"));
    if (command) remember(launches, toolId, { command: command.slice(0, 1024), parent }, 128);
  };
  const start = (id: string) => {
    if (active.has(id) || ended.has(id)) return false;
    active.add(id);
    return true;
  };
  const finish = (id: string, notification: boolean) => {
    active.delete(id);
    waits.delete(id);
    if (ended.get(id) === "notified") return false;
    remember(ended, id, notification ? "notified" : "terminal", 1024);
    return true;
  };
  const replace = (entries: unknown) => {
    const added: Task[] = [];
    const removed: string[] = [];
    const listed = new Map<string, Task>();
    if (!Array.isArray(entries)) return { added, removed };
    for (const entry of entries) {
      // A partial list cannot establish which tasks have stopped.
      if (!entry || typeof entry !== "object") return { added, removed };
      const id = text(Reflect.get(entry, "task_id"));
      const type = Reflect.get(entry, "task_type");
      if (!id || !text(type)) return { added, removed };

      // Agents and workflows report their own lifecycle. A roster update
      // must never settle one just because its command disappeared.
      if (!isClaudeBackgroundTask(type)) continue;
      listed.set(id, {
        id,
        type,
        description: text(Reflect.get(entry, "description")),
        parent: text(Reflect.get(entry, "parent_task_id")),
        toolId: text(Reflect.get(entry, "tool_use_id")),
      });
    }
    for (const task of listed.values()) {
      if (start(task.id)) added.push(task);
    }
    for (const id of active) {
      // A snapshot can go empty before the final notification. Release
      // liveness now and retain the identity for the real result.
      if (!listed.has(id)) {
        active.delete(id);
        // A native result can trail the empty roster. The user no longer
        // needs to act while we wait for that notification.
        if (waits.has(id)) waits.set(id, "working");
        removed.push(id);
      }
    }
    return { added, removed };
  };
  return {
    start,
    finish,
    replace,
    rememberLaunch,
    launch: (id: string | undefined) => (id ? launches.get(id) : undefined),
    ended: (id: string) => ended.has(id),
    active: (id: string) => active.has(id),
    hasWork: () => active.size > 0 || waits.size > 0,
    waitFor: (id: string) => waits.get(id),
    setWait: (id: string, wait: BackgroundTaskWait | null) => {
      if (wait) waits.set(id, wait);
      else waits.delete(id);
    },
    pause: (id: string) => {
      waits.delete(id);
      active.delete(id);
    },
  };
}
