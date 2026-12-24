import * as NodeOS from "node:os";
import type { ClaudeSettings } from "@notcodex/contracts";
import { parseGitfileTarget } from "@notcodex/shared/devHome";
import { isHostWindows } from "@notcodex/shared/hostProcess";
import { fromLenientJson } from "@notcodex/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { resolveClaudeConfigDirPath } from "./ClaudeHome.ts";

type Settings = Readonly<Record<string, unknown>>;
const decode = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const object = (value: unknown): Settings | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Settings) : undefined;

function validWindow(value: unknown) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100_000 &&
    value <= 1_000_000
    ? value
    : undefined;
}

function environmentWindow(value: string) {
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(value.trim());
  if (!match) return;
  const unit = match[2]?.toLowerCase();
  return validWindow(Number(match[1]) * (unit === "k" ? 1000 : unit === "m" ? 1_000_000 : 1));
}

// The setting is a window size. Claude reserves 33,000 tokens before that limit.
export function compactionMeter(window: number | undefined, maxTokens: number | undefined) {
  return window !== undefined && (maxTokens === undefined || window < maxTokens)
    ? { compactsAutomatically: true, autoCompactThreshold: window - 33_000 }
    : {};
}

// Claude reads repository-local settings from the main checkout, even in a
// linked worktree. Use the working directory when there is no repository.
const localDirectory = Effect.fn("ClaudeMeter.localDirectory")(function* (cwd: string) {
  if (yield* isHostWindows) return cwd;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const git = path.join(dir, ".git");
    const entry = yield* fs.stat(git).pipe(Effect.orElseSucceed(() => undefined));
    if (entry) {
      let root = dir;
      if (entry.type === "File" && entry.size < 4096) {
        const pointer = yield* fs.readFileString(git).pipe(
          Effect.map(parseGitfileTarget),
          Effect.orElseSucceed(() => undefined),
        );
        if (pointer) {
          const target = path.resolve(dir, pointer);
          const common = path.dirname(path.dirname(target));
          if (
            path.basename(path.dirname(target)) === "worktrees" &&
            path.basename(common) === ".git"
          ) {
            const back = yield* fs
              .readFileString(path.join(target, "gitdir"))
              .pipe(Effect.orElseSucceed(() => ""));
            if (back.trim() && path.resolve(target, back.trim()) === git)
              root = path.dirname(common);
          }
        }
      }
      return root === NodeOS.homedir() ? cwd : root;
    }
    if (path.dirname(dir) === dir) return cwd;
  }
});

// Cache paths for the session. Re-read settings once per new turn, never on
// a streaming delta. File contents remain local and do not enter usage events.
export const makeClaudeMeter = Effect.fn("ClaudeMeter.make")(function* (
  config: Pick<ClaudeSettings, "homePath" | "autoCompactWindow">,
  environment: NodeJS.ProcessEnv,
  cwd: string | undefined,
  launch: Settings | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* resolveClaudeConfigDirPath(config, environment, cwd);
  const root = cwd ? yield* localDirectory(cwd) : undefined;
  const paths = [
    ...(root && root !== cwd ? [path.join(root, ".claude", "settings.local.json")] : []),
    ...(cwd
      ? [
          path.join(cwd, ".claude", "settings.local.json"),
          path.join(cwd, ".claude", "settings.json"),
        ]
      : []),
    path.join(home, "settings.json"),
  ];
  return Effect.fn("ClaudeMeter.window")(function* (modelId: string | undefined) {
    const files = yield* Effect.forEach(
      paths,
      (file) =>
        fs.readFileString(file).pipe(
          Effect.flatMap(decode),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: "unbounded" },
    );
    const sources = [launch, ...files];
    const env = (key: string) => {
      for (const source of sources) {
        const value = object(source?.env)?.[key];
        if (typeof value === "string") return value;
      }
      return environment[key] ?? "";
    };
    const disabled = (key: string) => /^(1|true|yes|on)$/i.test(env(key).trim());
    if (
      disabled("DISABLE_COMPACT") ||
      disabled("DISABLE_AUTO_COMPACT") ||
      sources.find((entry) => typeof entry?.autoCompactEnabled === "boolean")
        ?.autoCompactEnabled === false
    )
      return;
    if (config.autoCompactWindow) return validWindow(Number(config.autoCompactWindow));
    const override = environmentWindow(env("CLAUDE_CODE_AUTO_COMPACT_WINDOW"));
    if (override !== undefined) return override;
    const model = modelId?.replace(/\[1m\]$/i, "");
    for (const source of sources) {
      const perModel = model
        ? object(object(source?.modelSettings)?.[model])?.autoCompactWindow
        : undefined;
      if (perModel === "auto") return;
      const size = validWindow(perModel) ?? validWindow(source?.autoCompactWindow);
      if (size !== undefined) return size;
    }
    return undefined;
  });
});
