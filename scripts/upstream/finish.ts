// oxlint-disable effecttsgo/node-builtin-import -- Runs on an exported tree, outside the app's runtime.
/**
 * Regenerates what depends on the renamed text: bundled assets, formatting, translation keys and the
 * recorded size of the agent instructions. Needs a renamed tree with its dependencies installed.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const TRANSLATED_APPS = ["apps/web", "apps/mobile", "apps/desktop"];
/** They write tracked files whose minified text the rename cannot fully map. */
const GENERATORS = [
  "scripts/generate-html-render.ts",
  "scripts/generate-mobile-wrapped.ts",
  "apps/desktop/scripts/build-preview-annotation-css.mjs",
];
const BUDGET_FILE = "apps/server/src/provider/agentContextBudget.json";
const BUDGET_TEST = "src/provider/AgentContextBudget.test.ts";

type Catalog = Record<string, unknown>;

const readJson = <T>(path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8")) as T;
const writeJson = (path: string, value: unknown) =>
  NodeFS.writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** Formatting moves JSX line breaks and with them the borders between strings, so join those. */
export function comparableMessage(message: unknown): string {
  if (!Array.isArray(message)) return JSON.stringify(message);
  const parts: unknown[] = [];
  for (const part of message) {
    const last = parts.at(-1);
    if (typeof part === "string" && typeof last === "string") parts[parts.length - 1] = last + part;
    else parts.push(part);
  }
  return JSON.stringify(parts);
}

/** Pairs each new key with the old key of the same English text. `null` marks text without one. */
export function matchCatalogKeys(before: Catalog, after: Catalog): Map<string, string | null> {
  const retired = new Map<string, string[]>();
  for (const [key, message] of Object.entries(before)) {
    if (key in after) continue;
    const text = comparableMessage(message);
    retired.set(text, [...(retired.get(text) ?? []), key]);
  }
  const pairs = new Map<string, string | null>();
  for (const [key, message] of Object.entries(after)) {
    if (key in before) {
      pairs.set(key, key);
      continue;
    }
    const candidates = retired.get(comparableMessage(message));
    // Several places can share one text. Use their translations in order and keep the last.
    pairs.set(
      key,
      candidates === undefined
        ? null
        : candidates.length > 1
          ? candidates.shift()!
          : candidates[0]!,
    );
  }
  return pairs;
}

/** Reads the measured values from the diff that the budget test prints when it fails. */
export function readMeasuredBudget(output: string): Record<string, number> {
  const measured: Record<string, number> = {};
  for (const [, name, value] of output.matchAll(/^\s*\+\s+"(\w+Bytes)": (\d+),?\s*$/gm)) {
    measured[name!] = Number(value);
  }
  return measured;
}

function run(root: string, directory: string, command: string, args: readonly string[]) {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: NodePath.join(root, directory),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", DO_NOT_TRACK: "1" },
    maxBuffer: 1 << 28,
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, output: `${result.stdout}\n${result.stderr}` };
}

function mustRun(root: string, directory: string, command: string, args: readonly string[]) {
  const { ok, output } = run(root, directory, command, args);
  if (!ok)
    throw new Error(`${command} ${args.join(" ")} failed in ${directory}:\n${output.slice(-4000)}`);
}

/** A translation key is a hash of the English text, so renamed text gets a new key. */
function rekeyTranslations(root: string, app: string) {
  const directory = NodePath.join(root, app, "src/i18n/translations");
  const files = NodeFS.readdirSync(directory).filter((file) => file.endsWith(".json"));
  const catalogs = new Map(
    files.map((file) => [file, readJson<Catalog>(NodePath.join(directory, file))]),
  );
  const before = catalogs.get("en.json")!;
  mustRun(root, app, process.execPath, ["node_modules/gt/bin/main.js", "generate"]);
  const after = readJson<Catalog>(NodePath.join(directory, "en.json"));
  const pairs = matchCatalogKeys(before, after);

  for (const [file, catalog] of catalogs) {
    if (file === "en.json") continue;
    const next: Catalog = {};
    for (const [key, previous] of pairs) {
      if (previous !== null && previous in catalog) next[key] = catalog[previous];
    }
    writeJson(NodePath.join(directory, file), next);
  }
  const values = [...pairs];
  return {
    app,
    messages: values.length,
    rekeyed: values.filter(([key, previous]) => previous !== null && previous !== key).length,
    untranslated: values.filter(([, previous]) => previous === null).map(([key]) => key),
  };
}

/** Upstream pins the byte size of its agent instructions, and our name has another length. */
function updateContextBudget(root: string) {
  const file = NodePath.join(root, BUDGET_FILE);
  if (!NodeFS.existsSync(file)) return {};
  const vp = NodePath.join(root, "node_modules/.bin/vp");
  const test = ["test", "run", BUDGET_TEST];
  const first = run(root, "apps/server", vp, test);
  if (first.ok) return {};
  const measured = readMeasuredBudget(first.output);
  if (Object.keys(measured).length === 0) {
    throw new Error(`${BUDGET_TEST} failed for another reason:\n${first.output.slice(-4000)}`);
  }
  writeJson(file, { ...readJson<Record<string, number>>(file), ...measured });
  mustRun(root, "apps/server", vp, test);
  return measured;
}

export function finishTree(root: string) {
  const vp = NodePath.join(root, "node_modules/.bin/vp");
  if (!NodeFS.existsSync(vp)) throw new Error(`Install the dependencies of ${root} first.`);
  for (const script of GENERATORS) mustRun(root, ".", process.execPath, [script]);
  // Before the catalogs, because the formatter changes the text that they are made from.
  mustRun(root, ".", vp, ["fmt"]);
  const translations = TRANSLATED_APPS.filter((app) =>
    NodeFS.existsSync(NodePath.join(root, app, "src/i18n/translations/en.json")),
  ).map((app) => rekeyTranslations(root, app));
  mustRun(root, ".", vp, ["fmt"]);
  return { translations, budget: updateContextBudget(root) };
}
