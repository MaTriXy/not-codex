import { readClaudeLaunchArgs } from "./ClaudeLaunchArgs.ts";
import { fromLenientJson } from "@notcodex/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

export type ClaudeSkillRoot = {
  readonly directory: string;
  readonly scope: "user" | "project";
  readonly prefix?: string;
};

// A caller-supplied environment is a plain object, without Windows' case-insensitive keys.
function windowsEnvironmentValue(environment: NodeJS.ProcessEnv, name: string) {
  const key = name.toLowerCase();
  return Object.entries(environment)
    .find(([candidate]) => candidate.toLowerCase() === key)?.[1]
    ?.trim();
}

function claudeManagedDirectory(
  path: Path.Path,
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): string | undefined {
  if (platform === "darwin") {
    return "/Library/Application Support/ClaudeCode";
  }
  if (platform === "win32") {
    const programFiles = windowsEnvironmentValue(environment, "ProgramFiles");
    return programFiles ? path.join(programFiles, "ClaudeCode") : undefined;
  }
  return "/etc/claude-code";
}

function claudeManagedSettingsPaths(
  path: Path.Path,
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): ReadonlyArray<string> {
  const managedDirectory = claudeManagedDirectory(path, platform, environment);
  const programData =
    platform === "win32" ? windowsEnvironmentValue(environment, "ProgramData") : undefined;
  return [
    ...(programData ? [path.join(programData, "ClaudeCode", "managed-settings.json")] : []),
    ...(managedDirectory ? [path.join(managedDirectory, "managed-settings.json")] : []),
  ];
}

/** Claude Code settings files, lowest precedence first. */
function claudeSettingsPaths(
  path: Path.Path,
  configDirPath: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): ReadonlyArray<string> {
  return [
    path.join(configDirPath, "settings.json"),
    ...(cwd
      ? [
          path.join(cwd, ".claude", "settings.json"),
          path.join(cwd, ".claude", "settings.local.json"),
        ]
      : []),
    ...claudeManagedSettingsPaths(path, platform, environment),
  ];
}

const SkillSettings = Schema.Struct({
  enabledPlugins: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  strictPluginOnlyCustomization: Schema.optional(Schema.Unknown),
  strictKnownMarketplaces: Schema.optional(Schema.Unknown),
  blockedMarketplaces: Schema.optional(Schema.Unknown),
});
const decodeLaunchSettings = Schema.decodeUnknownEffect(SkillSettings);
const decodeSkillSettings = Schema.decodeUnknownEffect(fromLenientJson(SkillSettings));

const LOCKABLE_CUSTOMIZATIONS = new Set<unknown>(["agents", "hooks", "mcp", "skills"]);
const isSkillsDirSource = Schema.is(Schema.Struct({ source: Schema.Literal("skills-dir") }));

/** Claude treats an invalid lock or allowlist in managed settings as restrictive. */
function blocksSkillsDirPlugins(managed: typeof SkillSettings.Type): boolean {
  const locked = managed.strictPluginOnlyCustomization ?? false;
  const allowed = managed.strictKnownMarketplaces ?? undefined;
  const blocked = managed.blockedMarketplaces;
  return (
    (Array.isArray(locked)
      ? locked.some((kind) => LOCKABLE_CUSTOMIZATIONS.has(kind))
      : locked !== false) ||
    (allowed !== undefined && !(Array.isArray(allowed) && allowed.some(isSkillsDirSource))) ||
    (Array.isArray(blocked) && blocked.some(isSkillsDirSource))
  );
}

const InstalledPlugins = Schema.fromJsonString(
  Schema.Struct({ plugins: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)) }),
);
const decodeInstalledPlugin = Schema.decodeUnknownOption(
  Schema.Struct({
    scope: Schema.Literals(["user", "project", "local", "managed"]),
    installPath: Schema.NonEmptyString,
    projectPath: Schema.optional(Schema.NonEmptyString),
  }),
);
const PluginManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optional(Schema.NonEmptyString),
    skills: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    defaultEnabled: Schema.optional(Schema.Unknown),
  }),
);
/** Claude compares plugin names case-insensitively. */
function pluginNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

const decodeManifest = Schema.decodeUnknownEffect(PluginManifest);
const decodeInstalled = Schema.decodeUnknownEffect(InstalledPlugins);
function isInsideDirectory(path: Path.Path, directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const readPluginManifest = Effect.fn("readPluginManifest")(function* (pluginPath: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem
    .readFileString(path.join(pluginPath, ".claude-plugin", "plugin.json"))
    .pipe(
      Effect.flatMap(decodeManifest),
      Effect.orElseSucceed(() => undefined),
    );
});

/** Declared skill folders that exist inside the install, through symlinks too, as the native loader requires. */
const containedSkillDirectories = Effect.fn("containedSkillDirectories")(function* (
  installPath: string,
  declared: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const canonicalInstallPath = yield* fileSystem
    .realPath(installPath)
    .pipe(Effect.orElseSucceed(() => undefined));
  const directories: Array<string> = [];
  for (const relative of declared) {
    const directory = path.resolve(installPath, relative);
    if (!isInsideDirectory(path, installPath, directory) || canonicalInstallPath === undefined) {
      continue;
    }
    const canonicalDirectory = yield* fileSystem
      .realPath(directory)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (
      canonicalDirectory !== undefined &&
      isInsideDirectory(path, canonicalInstallPath, canonicalDirectory)
    ) {
      directories.push(directory);
    }
  }
  return directories;
});

export const discoverClaudePluginRoots = Effect.fn("discoverClaudePluginRoots")(function* (
  configDirPath: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  personalEntries: ReadonlyArray<string>,
  launchArgs: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const managedPaths = new Set(claudeManagedSettingsPaths(path, platform, environment));
  const enabled = new Map<string, boolean>();
  const managedNames = new Set<string>();
  let blocked = false;
  const paths = claudeSettingsPaths(path, configDirPath, cwd, platform, environment);
  // The CLI applies --settings above project settings and below managed policy.
  for (const file of [
    ...paths.filter((file) => !managedPaths.has(file)),
    undefined,
    ...managedPaths,
  ]) {
    const settings =
      file === undefined
        ? yield* readClaudeLaunchArgs({ fileSystem, path, cwd, launchArgs }).pipe(
            Effect.flatMap((args) => decodeLaunchSettings(args.settings ?? {})),
            Effect.orElseSucceed(() => undefined),
          )
        : yield* fileSystem.readFileString(file).pipe(
            Effect.flatMap(decodeSkillSettings),
            Effect.orElseSucceed(() => undefined),
          );
    if (!settings) continue;
    const managed = file !== undefined && managedPaths.has(file);
    if (managed && blocksSkillsDirPlugins(settings)) blocked = true;
    for (const [key, value] of Object.entries(settings.enabledPlugins ?? {})) {
      if (typeof value !== "boolean") {
        enabled.delete(key);
        continue;
      }
      enabled.set(key, value);
      if (managed && key.includes("@"))
        managedNames.add(pluginNameKey(key.slice(0, key.indexOf("@"))));
    }
  }
  const roots: ClaudeSkillRoot[] = [];
  const claimed = new Set<string>();
  const addPlugin = Effect.fnUntraced(function* (
    installPath: string,
    scope: ClaudeSkillRoot["scope"],
    manifest: typeof PluginManifest.Type | undefined,
    name: string,
    personal: boolean,
  ) {
    const key = pluginNameKey(name);
    if (claimed.has(key) || (personal && managedNames.has(key))) return;
    claimed.add(key);
    const skills = manifest?.skills;
    const declared = typeof skills === "string" ? [skills] : (skills ?? []);
    const directories = yield* containedSkillDirectories(installPath, ["skills", ...declared]);
    if (
      !personal &&
      skills === undefined &&
      directories.length === 0 &&
      (yield* fileSystem
        .exists(path.join(installPath, "SKILL.md"))
        .pipe(Effect.orElseSucceed(() => false)))
    ) {
      directories.push(installPath);
    }
    for (const directory of new Set(directories)) {
      // A personal plugin's own SKILL.md remains an ordinary personal skill.
      if (personal && directory === installPath) continue;
      roots.push({ directory, scope, prefix: name });
    }
  });
  // An enabled installation claims its namespace before an unregistered wrapper.
  const installed = yield* fileSystem
    .readFileString(path.join(configDirPath, "plugins", "installed_plugins.json"))
    .pipe(
      Effect.flatMap(decodeInstalled),
      Effect.orElseSucceed(() => undefined),
    );
  const workspace =
    cwd === undefined
      ? undefined
      : yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => path.resolve(cwd)));
  for (const [key, records] of Object.entries(installed?.plugins ?? {}).sort()) {
    if (enabled.get(key) !== true) continue;
    for (const record of records) {
      const decoded = decodeInstalledPlugin(record);
      if (Option.isNone(decoded)) continue;
      const { scope, installPath, projectPath } = decoded.value;
      const local = scope === "local" || scope === "project";
      if (local && (!projectPath || path.resolve(projectPath) !== workspace)) continue;
      if (!path.isAbsolute(installPath)) continue;
      const directory = path.resolve(installPath);
      if (!(yield* fileSystem.exists(directory).pipe(Effect.orElseSucceed(() => false)))) continue;
      const manifest = yield* readPluginManifest(directory);
      const name = manifest?.name ?? key.split("@")[0];
      if (name) yield* addPlugin(directory, local ? "project" : "user", manifest, name, false);
      break;
    }
  }
  if (blocked) return roots;
  const plugins = yield* Effect.forEach(
    personalEntries.filter((entry) => !entry.startsWith(".") && entry !== "synced").sort(),
    (entry) => {
      const directory = path.join(configDirPath, "skills", entry);
      return readPluginManifest(directory).pipe(
        Effect.map((manifest) => ({ directory, manifest })),
      );
    },
    { concurrency: 16 },
  );
  for (const { directory, manifest } of plugins) {
    const name = manifest?.name;
    const defaultEnabled = manifest?.defaultEnabled ?? true;
    if (
      !name ||
      typeof defaultEnabled !== "boolean" ||
      !(enabled.get(name + "@skills-dir") ?? defaultEnabled)
    )
      continue;
    yield* addPlugin(directory, "user", manifest, name, true);
  }
  return roots;
});
