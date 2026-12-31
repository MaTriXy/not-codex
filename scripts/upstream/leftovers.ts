// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
/** Finds T3 keys, hosts, account ids, app ids, artwork and unapproved T3 names in a tree. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ARTWORK_FILE,
  ATTRIBUTION_FILES,
  DENIED,
  DENIED_IN_APP,
  TABLE_FILES,
  VERBATIM_FILES,
} from "./config.ts";
import { mapPath, mapSourceFile } from "./rename.ts";

const matches = (patterns: readonly RegExp[], path: string) =>
  patterns.some((pattern) => pattern.test(path));

/** A clean file is one that the rename leaves alone. */
export function findLeftoversInText(path: string, source: string): string[] {
  if (matches(TABLE_FILES, path)) return [];
  const mayNameUpstream = matches(ATTRIBUTION_FILES, path);
  const lines = source.split("\n");
  const found: string[] = [];
  for (const { pattern, reason, allowedInAttribution } of DENIED) {
    if (allowedInAttribution && mayNameUpstream) continue;
    const index = lines.findIndex((line) => pattern.test(line));
    if (index >= 0) found.push(`${path}:${index + 1} has ${reason}`);
  }
  if (mayNameUpstream || matches(VERBATIM_FILES, path)) return found;

  const mapped = mapSourceFile(path, source).split("\n");
  lines.forEach((line, index) => {
    const clean = mapped[index]!;
    if (line === clean) return;
    let start = 0;
    while (line[start] === clean[start]) start += 1;
    const excerpt = line.slice(Math.max(0, start - 30), start + 40).trim();
    found.push(`${path}:${index + 1} has a T3 name: ${excerpt}`);
  });
  return found;
}

/** What our layer removed from this file and what must not come back. */
export function findDeniedInApp(path: string, source: string): string[] {
  const lines = source.split("\n");
  return DENIED_IN_APP.flatMap(({ pattern, reason, files }) => {
    const index = files.test(path) ? lines.findIndex((line) => pattern.test(line)) : -1;
    return index < 0 ? [] : [`${path}:${index + 1} has ${reason}`];
  });
}

export function findLeftovers(root: string, files: readonly string[]): string[] {
  const artworkFile = NodePath.join(root, ARTWORK_FILE);
  const artwork = NodeFS.existsSync(artworkFile)
    ? (JSON.parse(NodeFS.readFileSync(artworkFile, "utf8")) as Record<string, string>)
    : {};
  const found: string[] = [];
  for (const path of files) {
    const file = NodePath.join(root, path);
    const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
    // A path in the index can be deleted, or be a submodule.
    if (!stat?.isFile()) continue;
    if (!matches(VERBATIM_FILES, path) && mapPath(path) !== path) {
      found.push(`${path} has a T3 name in its path`);
    }
    const bytes = NodeFS.readFileSync(file);
    const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    if (artwork[digest]) found.push(`${path} is T3's artwork ${artwork[digest]}`);
    const source = bytes.toString("utf8");
    const isText = !bytes.includes(0) && Buffer.from(source, "utf8").equals(bytes);
    found.push(
      ...findLeftoversInText(path, isText ? source : bytes.toString("latin1")).filter(
        // Binary data can contain "t3" by chance, but not a key.
        (entry) => isText || !entry.includes(" has a T3 name: "),
      ),
    );
  }
  return found;
}
