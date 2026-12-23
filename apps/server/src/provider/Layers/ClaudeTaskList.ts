import type { ThreadId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { resolveClaudeHomePath } from "../Drivers/ClaudeHome.ts";

type TaskTool = { readonly toolName: string; readonly input: Record<string, unknown> };

const decodeTask = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      subject: Schema.String,
      status: Schema.Literals(["pending", "in_progress", "completed"]),
      metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      blockedBy: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);

export type ClaudeTaskList = Effect.Success<ReturnType<typeof makeClaudeTaskList>>;

// Task lists belong to a thread even when Claude replaces its conversation.
// Respect an explicit list ID so intentionally shared work stays shared.
export const makeClaudeTaskList = Effect.fn("makeClaudeTaskList")(function* (options: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly environment: NodeJS.ProcessEnv;
  readonly cwd: string | undefined;
  readonly threadId: ThreadId;
  readonly previousSession: string | undefined;
}) {
  const { fileSystem: fs, path, environment, cwd, threadId, previousSession } = options;
  const shared = environment.CLAUDE_CODE_TASK_LIST_ID?.trim();
  const listId = shared || threadId;
  const config = environment.CLAUDE_CONFIG_DIR?.trim();
  const home = config
    ? path.resolve(cwd ?? ".", config)
    : path.join(
        yield* resolveClaudeHomePath({ homePath: "" }).pipe(Effect.provideService(Path.Path, path)),
        ".claude",
      );
  const root = path.join(home, "tasks");
  const directory = path.join(root, listId.replace(/[^a-zA-Z0-9_-]/g, "-"));

  // Never follow a link into another list or import the old process lock.
  const files = Effect.fnUntraced(function* (dir: string) {
    const base = yield* fs.realPath(root);
    const canonical = path.join(base, path.basename(dir));
    if ((yield* fs.realPath(dir)) !== canonical) return [];
    const names = (yield* fs.readDirectory(canonical)).filter(
      (name) => /^\d+\.json$/.test(name) || name === ".highwatermark",
    );
    return yield* Effect.filter(
      names,
      (name) =>
        Effect.gen(function* () {
          const file = path.join(canonical, name);
          return (yield* fs.realPath(file)) === file && (yield* fs.stat(file)).type === "File";
        }).pipe(Effect.orElseSucceed(() => false)),
      { concurrency: 8 },
    );
  });
  // An older installation stored tasks under the native session UUID. Publish
  // the copy only after it is complete. Leave both existing lists untouched.
  if (!shared && previousSession && previousSession !== listId) {
    yield* Effect.gen(function* () {
      if (yield* fs.exists(directory)) return;
      const source = path.join(root, previousSession);
      const names = yield* files(source);
      if (!names.length) return;
      const stage = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: ".adopt-" });
      const copy = path.join(stage, "tasks");
      yield* fs.makeDirectory(copy);
      for (const name of names) {
        yield* fs.copyFile(path.join(source, name), path.join(copy, name));
      }
      if (!(yield* fs.exists(directory))) yield* fs.rename(copy, directory);
    }).pipe(Effect.scoped, Effect.ignore);
  }

  const tasks = new Map<string, ClaudeTaskState>();
  const pending = new Map<string, TaskTool>();
  let loaded = false;
  const load = Effect.fnUntraced(function* () {
    const names = (yield* files(directory))
      .filter((name) => name !== ".highwatermark")
      .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
    const entries = yield* Effect.forEach(
      names,
      (name) =>
        fs.readFileString(path.join(directory, name)).pipe(
          Effect.map((contents) => Option.getOrUndefined(decodeTask(contents))),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: 8 },
    );
    for (const task of entries) if (task) addTask(tasks, task);
  });
  const update = Effect.fnUntraced(function* (
    tool: TaskTool,
    result: Record<string, unknown> | undefined,
    text: string,
  ) {
    const snapshot = tool.toolName === "TaskList" && Array.isArray(result?.tasks);
    let restored = false;
    if (!loaded) {
      loaded = true;
      if (!snapshot) {
        yield* load().pipe(Effect.ignore);
        restored = tasks.size > 0;
      }
    }
    return applyClaudeTaskToolResult(tasks, tool, result, text) || restored;
  });
  return { listId, pending, update, plan: () => planStepsFromClaudeTasks(tasks) };
});

export type PlanStep = {
  step: string;
  status: "pending" | "inProgress" | "completed";
};

interface ClaudeTaskState {
  readonly id: string;
  subject: string;
  status: PlanStep["status"];
  readonly blockedBy: Set<string>;
}

export function isClaudeTaskTool(toolName: string): boolean {
  return toolName === "TaskCreate" || toolName === "TaskUpdate" || toolName === "TaskList";
}

function normalizeClaudeTaskStatus(value: unknown): PlanStep["status"] {
  return value === "completed" ? "completed" : value === "in_progress" ? "inProgress" : "pending";
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readStringArray(value: unknown): Array<string> {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

function readClaudeTaskFromResult(
  result: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const task = result?.task;
  return task !== null && typeof task === "object" && !Array.isArray(task)
    ? (task as Record<string, unknown>)
    : undefined;
}

function addTask(tasks: Map<string, ClaudeTaskState>, task: Record<string, unknown>) {
  const id = readString(task.id);
  const subject = readString(task.subject);
  if (
    !id ||
    !subject ||
    (task.metadata && typeof task.metadata === "object" && Reflect.get(task.metadata, "_internal"))
  )
    return;
  tasks.set(id, {
    id,
    subject,
    status: normalizeClaudeTaskStatus(task.status),
    blockedBy: new Set(readStringArray(task.blockedBy)),
  });
}

function applyClaudeTaskToolResult(
  tasks: Map<string, ClaudeTaskState>,
  tool: TaskTool,
  result: Record<string, unknown> | undefined,
  text: string,
): boolean {
  if (result?.success === false) return false;

  let changed = false;
  if (tool.toolName === "TaskList") {
    const resultTasks = result?.tasks;
    if (!Array.isArray(resultTasks)) {
      return false;
    }
    const hadTasks = tasks.size > 0;
    tasks.clear();
    for (const entry of resultTasks) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      addTask(tasks, entry as Record<string, unknown>);
    }
    return hadTasks || tasks.size > 0;
  }

  if (tool.toolName === "TaskCreate") {
    const resultTask = readClaudeTaskFromResult(result);
    // Claude subagents send text in place of tool_use_result.
    const created = /^Task #(\S+) created successfully: (.+)$/s.exec(text);
    const id = readString(resultTask?.id) ?? created?.[1];
    const subject =
      readString(resultTask?.subject) ?? readString(created?.[2]) ?? readString(tool.input.subject);
    if (!id || !subject) {
      return false;
    }
    tasks.set(id, {
      id,
      subject,
      status: normalizeClaudeTaskStatus(tool.input.status),
      blockedBy: new Set(readStringArray(tool.input.blockedBy)),
    });
    return true;
  }

  const taskId = readString(tool.input.taskId) ?? readString(result?.taskId);
  if (!taskId) {
    return false;
  }
  if (!result && !text.startsWith("Updated task #" + taskId + " ")) return false;
  if (tool.input.status === "deleted") return tasks.delete(taskId);
  const task = tasks.get(taskId);
  if (!task) {
    return false;
  }
  const subject = readString(tool.input.subject);
  if (subject && task.subject !== subject) {
    task.subject = subject;
    changed = true;
  }
  if (typeof tool.input.status === "string") {
    const status = normalizeClaudeTaskStatus(tool.input.status);
    if (task.status !== status) {
      task.status = status;
      changed = true;
    }
  }
  for (const dependency of readStringArray(tool.input.addBlockedBy)) {
    if (!task.blockedBy.has(dependency)) {
      task.blockedBy.add(dependency);
      changed = true;
    }
  }
  for (const dependency of readStringArray(tool.input.removeBlockedBy)) {
    if (task.blockedBy.delete(dependency)) {
      changed = true;
    }
  }
  return changed;
}

function planStepsFromClaudeTasks(tasks: Map<string, ClaudeTaskState>): PlanStep[] {
  return Array.from(tasks.values()).map((task) => {
    const blockedBy = Array.from(task.blockedBy);
    const blockedSuffix = blockedBy.length > 0 ? ` (blocked by #${blockedBy.join(", #")})` : "";
    return {
      step: `${task.subject}${blockedSuffix}`,
      status: task.status,
    };
  });
}
