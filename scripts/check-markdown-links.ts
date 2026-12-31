#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
/** `vp run docs:check-links`. Fails when a Markdown file links to a local file that does not exist. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { DROPPED_PATHS } from "./upstream/config.ts";

const root = NodePath.resolve(import.meta.dirname, "..");

/** The local target of a link, or null for a web address or a heading of the same page. */
function localTarget(raw: string): string | null {
  const value = raw.replace(/^<|>$/g, "").split(/[?#]/u, 1)[0] ?? "";
  return value === "" || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value) ? null : decodeURI(value);
}

/** Code is not a link. Newlines stay, so that line numbers are right. */
const withoutCode = (markdown: string) =>
  markdown.replace(/^( *)(`{3,}|~{3,})[^]*?^ *\2|(`+)(?!`)[^]*?[^`]\3(?!`)/gmu, (code) =>
    code.replace(/[^\n]/gu, ""),
  );

function brokenLinks(file: string): string[] {
  const text = withoutCode(NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
  const links = [
    ...text.matchAll(/\]\(\s*([^)\s]+)[^)]*\)/gu),
    ...text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gmu),
  ];
  return links.flatMap((link) => {
    const target = localTarget(link[1] ?? "");
    if (target === null) return [];
    const path = target.startsWith("/")
      ? target.slice(1)
      : NodePath.join(NodePath.dirname(file), target);
    if (NodeFS.existsSync(NodePath.join(root, path))) return [];
    // Imported documents link to files that the import leaves out.
    if (DROPPED_PATHS.some((dropped) => dropped.test(path))) return [];
    return [`${file}:${text.slice(0, link.index).split("\n").length} -> ${target}`];
  });
}

const files = NodeChildProcess.execFileSync(
  "git",
  ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "*.md"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => file !== "" && NodeFS.existsSync(NodePath.join(root, file)));
const broken = files.flatMap(brokenLinks);

if (broken.length > 0) {
  process.stderr.write(`${broken.join("\n")}\n\n${broken.length} broken local link(s).\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Checked ${files.length} Markdown files. All local links work.\n`);
}
