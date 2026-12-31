#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
/** `vp run docs:check-links`. Fails when a Markdown file links to a local file or heading that does not exist. */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { DROPPED_PATHS } from "./upstream/config.ts";

/** The file and the heading of a local link, or null for a web address. The file is empty for the same page. */
function localTarget(raw: string): { readonly file: string; readonly heading: string } | null {
  const value = raw.replace(/^<|>$/g, "");
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value)) return null;
  const [address = "", heading = ""] = value.split("#", 2);
  return {
    file: decodeURI(address.split("?", 1)[0] ?? ""),
    heading: decodeURIComponent(heading),
  };
}

const withoutFences = (markdown: string) =>
  markdown.replace(/^( *)(`{3,}|~{3,})[^]*?^ *\2/gmu, (code) => code.replace(/[^\n]/gu, ""));

/** The heading ids that GitHub gives a page, and the ids that the page sets in HTML. */
export function headingIds(markdown: string): ReadonlySet<string> {
  const text = withoutFences(markdown);
  const ids = new Set(
    [...text.matchAll(/<[a-z][^>]*\s(?:id|name)="([^"]+)"/giu)].map((id) => id[1]!),
  );
  const seen = new Map<string, number>();
  for (const [, title = ""] of text.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gmu)) {
    const slug = title
      .replace(/!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/gu, "$1")
      .replace(/<[^>]+>/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /gu, "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    ids.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return ids;
}

/** Code is not a link. Newlines stay, so that line numbers are right. */
const withoutCode = (markdown: string) =>
  markdown.replace(/^( *)(`{3,}|~{3,})[^]*?^ *\2|(`+)(?!`)[^]*?[^`]\3(?!`)/gmu, (code) =>
    code.replace(/[^\n]/gu, ""),
  );

export function brokenLinks(root: string, file: string): string[] {
  const text = withoutCode(NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
  const links = [
    ...text.matchAll(/\]\(\s*([^)\s]+)[^)]*\)/gu),
    ...text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gmu),
  ];
  return links.flatMap((link) => {
    const target = localTarget(link[1] ?? "");
    if (target === null) return [];
    const path =
      target.file === ""
        ? file
        : target.file.startsWith("/")
          ? target.file.slice(1)
          : NodePath.join(NodePath.dirname(file), target.file);
    const absolute = NodePath.join(root, path);
    if (NodeFS.existsSync(absolute)) {
      const known =
        target.heading === "" ||
        !path.endsWith(".md") ||
        headingIds(NodeFS.readFileSync(absolute, "utf8")).has(target.heading);
      if (known) return [];
    }
    // Imported documents link to files that the import leaves out.
    else if (DROPPED_PATHS.some((dropped) => dropped.test(path))) return [];
    return [`${file}:${text.slice(0, link.index).split("\n").length} -> ${link[1]}`];
  });
}

function main() {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const files = NodeChildProcess.execFileSync(
    "git",
    ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "-z", "*.md"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter((file) => file !== "" && NodeFS.existsSync(NodePath.join(root, file)));
  const broken = files.flatMap((file) => brokenLinks(root, file));

  if (broken.length > 0) {
    process.stderr.write(`${broken.join("\n")}\n\n${broken.length} broken local link(s).\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `Checked ${files.length} Markdown files. All local links and headings work.\n`,
    );
  }
}

if (import.meta.main) main();
