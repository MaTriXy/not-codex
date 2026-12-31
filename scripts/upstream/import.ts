#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
// Imports one T3 Code commit into `vendor/t3code`. It works in a temporary folder and never touches
// your files, index or current branch. See docs/upstream/README.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  ARTWORK_FILE,
  ARTWORK_PATHS,
  PIN_FILE,
  PIN_TRAILER,
  UPSTREAM_REPOSITORY,
  VENDOR_BRANCH,
} from "./config.ts";
import { findLeftovers } from "./leftovers.ts";
import { finishTree } from "./finish.ts";
import { listFiles, renameTree } from "./rename.ts";

const log = (message: string) => process.stdout.write(`${message}\n`);

function command(
  name: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; allowFailure?: boolean } = {},
): string {
  const result = NodeChildProcess.spawnSync(name, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    input: options.input,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (options.allowFailure) return "";
    const output = `${result.stdout}\n${result.stderr}`.trim().slice(-4000);
    throw new Error(`${name} ${args.slice(0, 6).join(" ")} failed:\n${output}`);
  }
  return result.stdout.trim();
}

/** Needs several GB and many files. `/tmp` is often in memory, so prefer `/var/tmp`. */
function makeWorkDirectory(): string {
  const onDisk = "/var/tmp";
  const useDisk = !process.env.TMPDIR && NodeFS.existsSync(onDisk);
  return NodeFS.mkdtempSync(NodePath.join(useDisk ? onDisk : NodeOS.tmpdir(), "not-codex-import-"));
}

/** Runs the pnpm version that the pin names, because Vite+ users have no `pnpm` command. */
function installDependencies(root: string, store: string) {
  const { packageManager } = JSON.parse(
    NodeFS.readFileSync(NodePath.join(root, "package.json"), "utf8"),
  ) as { packageManager: string };
  const install = ["install", "--frozen-lockfile", "--ignore-scripts", `--store-dir=${store}`];
  command("npx", ["--yes", packageManager.split("+")[0]!, ...install], { cwd: root });
}

function findCommit(source: string, wanted: string): string {
  if (!NodeFS.existsSync(source)) {
    log(`Cloning ${UPSTREAM_REPOSITORY} into ${source}`);
    command("git", ["clone", "--no-checkout", UPSTREAM_REPOSITORY, source]);
  }
  const git = (args: readonly string[], allowFailure = false) =>
    command("git", ["-C", source, ...args], { allowFailure });
  const lookUp = (name: string) => git(["rev-parse", "--verify", "-q", `${name}^{commit}`], true);
  if (wanted !== "latest") {
    if (!/^[0-9a-f]{40}$/.test(wanted)) {
      throw new Error('Give the full commit id of a T3 Code commit, or "latest".');
    }
    const known = lookUp(wanted);
    if (known) return known;
  }
  log("Fetching T3 Code");
  git(["fetch", "--quiet", "origin", "main"]);
  const found = lookUp(wanted === "latest" ? "FETCH_HEAD" : wanted);
  if (!found) throw new Error(`T3 Code has no commit ${wanted} on main.`);
  return found;
}

/** Digests of T3's artwork, so that `check.ts` can see it under any file name. */
function recordArtwork(root: string): string {
  const digests = new Map<string, string>();
  for (const path of listFiles(root)) {
    if (!ARTWORK_PATHS.some((pattern) => pattern.test(path))) continue;
    const bytes = NodeFS.readFileSync(NodePath.join(root, path));
    digests.set(NodeCrypto.createHash("sha256").update(bytes).digest("hex"), path);
  }
  const sorted = [...digests].sort(([, a], [, b]) => (a < b ? -1 : 1));
  return `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`;
}

function buildTree(source: string, pin: string, date: string, directory: string): string {
  const root = NodePath.join(directory, "tree");
  const exportEnv = { GIT_INDEX_FILE: NodePath.join(directory, "export.index") };
  const git = ["-C", source, "-c", "core.autocrlf=false"];
  command("git", [...git, "read-tree", pin], { env: exportEnv });
  command("git", [...git, "checkout-index", "--all", `--prefix=${root}/`], { env: exportEnv });

  const artwork = recordArtwork(root);
  const report = renameTree(root);
  log(`Renamed ${report.changed} files, moved ${report.moved}, left out ${report.dropped}.`);

  log("Installing dependencies");
  installDependencies(root, NodePath.join(directory, "store"));
  log("Formatting, matching translations and measuring agent instructions");
  const { translations, budget } = finishTree(root);
  for (const { app, messages, rekeyed, untranslated } of translations) {
    log(`${app}: ${messages} messages, ${rekeyed} new keys, ${untranslated.length} without match.`);
  }
  log(`Agent instruction sizes updated: ${JSON.stringify(budget)}`);

  const write = (path: string, content: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, path), content);
  };
  write(ARTWORK_FILE, artwork);
  write(
    PIN_FILE,
    `${JSON.stringify({ repository: UPSTREAM_REPOSITORY, pin, committed: date }, null, 2)}\n`,
  );
  return root;
}

function commitTree(
  repository: string,
  root: string,
  files: readonly string[],
  directory: string,
): string {
  const env = {
    GIT_DIR: repository,
    GIT_WORK_TREE: root,
    GIT_INDEX_FILE: NodePath.join(directory, "import.index"),
  };
  command(
    "git",
    [
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.fileMode=true",
      "update-index",
      "--add",
      "-z",
      "--stdin",
    ],
    { cwd: root, env, input: files.map((file) => `${file}\0`).join("") },
  );
  return command("git", ["write-tree"], { cwd: root, env });
}

function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    allowPositionals: true,
    options: {
      branch: { type: "string", default: VENDOR_BRANCH },
      source: { type: "string" },
      trailer: { type: "string", multiple: true, default: [] },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (positionals.length !== 1) {
    throw new Error(
      "Usage: node scripts/upstream/import.ts <commit | latest> [--branch <name>] " +
        '[--source <clone>] [--trailer "<Key>: <value>"] [--dry-run]',
    );
  }

  const here = import.meta.dirname;
  const locate = ["-C", here, "rev-parse", "--path-format=absolute", "--git-common-dir"];
  const repository = command("git", locate);
  const source =
    values.source ?? NodePath.join(NodePath.dirname(repository), ".repos/t3code-upstream");
  const pin = findCommit(NodePath.resolve(source), positionals[0]!);
  const date = command("git", ["-C", source, "show", "-s", "--format=%cs", pin]);
  const git = (args: readonly string[], options = {}) =>
    command("git", [`--git-dir=${repository}`, ...args], options);
  const ref = `refs/heads/${values.branch}`;
  const parent = git(["rev-parse", "--verify", "-q", ref], { allowFailure: true });

  const directory = makeWorkDirectory();
  try {
    log(`Importing T3 Code ${pin} (${date})`);
    const root = buildTree(source, pin, date, directory);
    const files = listFiles(root);
    const leftovers = findLeftovers(root, files);
    if (leftovers.length > 0) {
      const list = leftovers.slice(0, 40).map((entry) => `  ${entry}`);
      throw new Error(`T3 names or ids remain. Add rules to config.ts.\n${list.join("\n")}`);
    }

    const tree = commitTree(repository, root, files, directory);
    log(`Tree ${tree}`);
    if (values["dry-run"]) return;
    if (parent && git(["rev-parse", `${parent}^{tree}`]) === tree) {
      log(`${values.branch} already holds this tree.`);
      return;
    }
    const message = [
      `Import T3 Code ${pin.slice(0, 10)} (${date})`,
      "",
      "Output of scripts/upstream/import.ts. Do not edit files on this branch by hand.",
      "",
      `${PIN_TRAILER}: ${pin}`,
      ...values.trailer,
      "",
    ].join("\n");
    const commit = git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"], {
      input: message,
    });
    // The last argument stops the update when another import finished first.
    git(["update-ref", ref, commit, parent || "0".repeat(commit.length)]);
    log(`${values.branch} is now ${commit}`);
    log(`Next: git merge ${values.branch}, then vp install and vp run upstream:check.`);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
