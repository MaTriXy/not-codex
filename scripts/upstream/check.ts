#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
/**
 * `vp run upstream:check`. Fails when the repository holds a T3 key, host, account id, app id,
 * artwork or unapproved T3 name, or when an imported file changed that `hooks.json` does not list.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { ARTWORK_FILE, DENIED_IN_APP, PIN_FILE, PIN_TRAILER } from "./config.ts";
import { compareWithHooks, type HookGroup } from "./hooks.ts";
import { findDeniedInApp, findLeftovers } from "./leftovers.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");
const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
const list = (output: string) => output.split("\0").filter(Boolean);
const readJson = <T>(path: string) =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(root, path), "utf8")) as T;

function checkHooks(): string[] {
  const { pin } = readJson<{ pin: string }>(PIN_FILE);
  // The newest import in our history. It must be the one that the pin record names.
  const imported = git("log", "-1", "--format=%H", `--grep=^${PIN_TRAILER}: ${pin}$`).trim();
  if (!imported) {
    return [
      `No commit in this history imports ${pin}. Merge vendor/t3code with a merge commit, never ` +
        "with a squash, and check out the full history.",
    ];
  }
  const changed = list(
    git("diff", "--no-renames", "--name-only", "--diff-filter=MDT", "-z", imported),
  );
  return compareWithHooks(changed, readJson<readonly HookGroup[]>("scripts/upstream/hooks.json"), [
    PIN_FILE,
    ARTWORK_FILE,
  ]);
}

const files = list(git("ls-files", "--cached", "--others", "--exclude-standard", "-z"));
const checkedInApp = files.filter(
  (path) =>
    DENIED_IN_APP.some((rule) => rule.files.test(path)) &&
    NodeFS.existsSync(NodePath.join(root, path)),
);
const problems = [
  ...findLeftovers(root, files),
  ...checkedInApp.flatMap((path) =>
    findDeniedInApp(path, NodeFS.readFileSync(NodePath.join(root, path), "utf8")),
  ),
  ...checkHooks(),
];
if (problems.length > 0) {
  process.stderr.write(`${problems.join("\n")}\n\n${problems.length} problem(s). `);
  process.stderr.write("See docs/upstream/README.md.\n");
  process.exitCode = 1;
} else {
  process.stdout.write(
    `Checked ${files.length} files. No T3 leftovers, and every hook is listed.\n`,
  );
}
