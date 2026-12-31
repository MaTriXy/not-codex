// oxlint-disable effecttsgo/node-builtin-import -- Runs on a plain checkout, before dependencies are installed.
/**
 * Turns an exported T3 Code tree into a Not Codex tree, in place. A pure mapping of text and
 * paths: no clock, network or locale, and files in sorted order, so two runs give one result.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  DROPPED_PATHS,
  EXACT_NAME_RULES,
  IDENTITY_EDITS,
  KEPT_NAMES,
  type NameRule,
  OPAQUE_IDENTITIES,
  SAMPLE_TEXT_FILES,
  SHORT_NAME_RULES,
  VERBATIM_FILES,
} from "./config.ts";

/** Longer lines are minified or generated, where "t3" alone is often not a name. */
const MINIFIED_LINE_LENGTH = 5000;
const KEPT = new RegExp(KEPT_NAMES.map(({ pattern }) => `(?:${pattern.source})`).join("|"), "g");
const MAY_CONTAIN_NAME = new RegExp(
  ["t3", "pingdotgg", ...OPAQUE_IDENTITIES.map(([from]) => RegExp.escape(from))].join("|"),
  "i",
);
const ENCODED_TEXT = /[A-Za-z0-9+/=]{60,}/g;
const LONG_HEX = /\b[0-9a-f]{32,}\b/g;

const matches = (patterns: readonly RegExp[], value: string) =>
  patterns.some((pattern) => pattern.test(value));

/** Base64 data and hashes can contain "t3" by chance. */
const isEncodedData = (value: string) =>
  /[a-z]/.test(value) &&
  /[A-Z]/.test(value) &&
  (value.match(/\d/g)?.length ?? 0) >= 4 &&
  !/t3tools|t3code/i.test(value);

const applyRule = (text: string, { from, to, files }: NameRule, path: string) => {
  if (files && !files.test(path)) return text;
  return typeof from === "string" ? text.replaceAll(from, to) : text.replace(from, to);
};

export function mapText(
  source: string,
  { path = "", exactOnly = false }: { readonly path?: string; readonly exactOnly?: boolean } = {},
): string {
  if (matches(SAMPLE_TEXT_FILES, path)) return source.replaceAll("@t3tools/", "@notcodex/");
  if (!MAY_CONTAIN_NAME.test(source)) return source;

  // Identities first: they look like encoded data.
  let text = source;
  for (const [from, to] of OPAQUE_IDENTITIES) text = text.replaceAll(from, to);

  // Kept text becomes a private-use token that no rule can match.
  const held: string[] = [];
  const hold = (value: string) => `\uE000${held.push(value) - 1}\uE001`;
  text = text
    .replace(ENCODED_TEXT, (value) => (isEncodedData(value) ? hold(value) : value))
    .replace(LONG_HEX, hold)
    .replace(KEPT, hold);

  for (const rule of EXACT_NAME_RULES) text = applyRule(text, rule, path);
  if (!exactOnly) for (const rule of SHORT_NAME_RULES) text = applyRule(text, rule, path);

  // A held value can contain an earlier token.
  while (text.includes("\uE000")) {
    text = text.replace(/\uE000(\d+)\uE001/g, (_, index: string) => held[Number(index)]!);
  }
  return text;
}

export function mapPath(path: string): string {
  const vendored = /^(.*?\/)(Vendor\/.*)$/.exec(path);
  if (vendored) return mapText(vendored[1]!) + vendored[2]!;
  return matches(VERBATIM_FILES, path) ? path : mapText(path);
}

export function mapSourceFile(path: string, source: string): string {
  // The lockfile's integrity hashes are data.
  const isLockfile = path === "pnpm-lock.yaml";
  // Long lines of JSON are readable text, except in a generated file, which holds minified code.
  const isData = /(?<!\.generated)\.(?:json|ndjson)$/.test(path);
  return source
    .split("\n")
    .map((line) =>
      isLockfile && line.includes("integrity:")
        ? line
        : mapText(line, { path, exactOnly: !isData && line.length > MINIFIED_LINE_LENGTH }),
    )
    .join("\n");
}

function* walk(directory: string): Generator<string> {
  const entries = NodeFS.readdirSync(directory, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Every file below the root in a stable order, without installed dependencies. */
export const listFiles = (root: string): string[] =>
  [...walk(root)].map((file) => NodePath.relative(root, file).split(NodePath.sep).join("/"));

function removeEmptyDirectories(directory: string): boolean {
  let empty = true;
  for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    const removed =
      entry.isDirectory() && removeEmptyDirectories(NodePath.join(directory, entry.name));
    if (!removed) empty = false;
  }
  if (empty) NodeFS.rmdirSync(directory);
  return empty;
}

export interface RenameReport {
  readonly files: number;
  readonly dropped: number;
  readonly changed: number;
  readonly moved: number;
  readonly verbatim: number;
  readonly binary: number;
}

export function renameTree(root: string): RenameReport {
  for (const required of ["pnpm-workspace.yaml", "LICENSE", "oxlint-plugin-t3code"]) {
    if (!NodeFS.existsSync(NodePath.join(root, required))) {
      throw new Error(`${root} is not an unmodified T3 Code export: ${required} is missing.`);
    }
  }
  if (NodeFS.existsSync(NodePath.join(root, ".git"))) {
    throw new Error(`${root} is a checkout. Rename an export, because the change is in place.`);
  }

  const report = { files: 0, dropped: 0, changed: 0, moved: 0, verbatim: 0, binary: 0 };
  const targets = new Map<string, string>();
  const moves: (readonly [string, string])[] = [];

  for (const path of listFiles(root)) {
    const file = NodePath.join(root, path);
    report.files += 1;
    if (matches(DROPPED_PATHS, path)) {
      NodeFS.unlinkSync(file);
      report.dropped += 1;
      continue;
    }

    const target = mapPath(path);
    const other = targets.get(target);
    if (other !== undefined) throw new Error(`${other} and ${path} both become ${target}.`);
    targets.set(target, path);
    if (target !== path) moves.push([path, target]);

    if (NodeFS.lstatSync(file).isSymbolicLink()) {
      const link = NodeFS.readlinkSync(file);
      const mapped = mapText(link);
      if (mapped !== link) {
        NodeFS.unlinkSync(file);
        NodeFS.symlinkSync(mapped, file);
      }
      continue;
    }
    if (matches(VERBATIM_FILES, path)) {
      report.verbatim += 1;
      continue;
    }
    const bytes = NodeFS.readFileSync(file);
    const source = bytes.toString("utf8");
    if (bytes.includes(0) || !Buffer.from(source, "utf8").equals(bytes)) {
      report.binary += 1;
      continue;
    }
    const mapped = mapSourceFile(path, source);
    if (mapped !== source) {
      NodeFS.writeFileSync(file, mapped);
      report.changed += 1;
    }
  }

  for (const [from, to] of moves) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, to)), { recursive: true });
    NodeFS.renameSync(NodePath.join(root, from), NodePath.join(root, to));
    report.moved += 1;
  }
  removeEmptyDirectories(root);

  for (const { file, count, from, to } of IDENTITY_EDITS) {
    const path = NodePath.join(root, file);
    const source = NodeFS.readFileSync(path, "utf8");
    const found = source.split(from).length - 1;
    if (found !== count) {
      throw new Error(
        `${file} has ${found} of ${count} copies of ${from}. Upstream changed it; update IDENTITY_EDITS.`,
      );
    }
    NodeFS.writeFileSync(path, source.replaceAll(from, to));
  }

  // The lockfile records a hash of .pnpmfile.cjs, which the rename changes.
  const pnpmfile = NodeFS.readFileSync(NodePath.join(root, ".pnpmfile.cjs"));
  const checksum = NodeCrypto.createHash("sha256").update(pnpmfile).digest("base64");
  const lockfile = NodePath.join(root, "pnpm-lock.yaml");
  NodeFS.writeFileSync(
    lockfile,
    NodeFS.readFileSync(lockfile, "utf8").replace(
      /^pnpmfileChecksum: .*$/m,
      `pnpmfileChecksum: sha256-${checksum}`,
    ),
  );
  return report;
}
