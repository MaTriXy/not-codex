import { describe, expect, it } from "vite-plus/test";

import { comparableMessage, matchCatalogKeys, readMeasuredBudget } from "./finish.ts";
import { OPAQUE_IDENTITIES } from "./config.ts";
import { compareWithHooks } from "./hooks.ts";
import { findDeniedInApp, findLeftoversInText } from "./leftovers.ts";
import { mapPath, mapSourceFile, mapText } from "./rename.ts";

describe("rename", () => {
  it.each([
    [
      'import { Thread } from "@t3tools/contracts/thread";',
      'import { Thread } from "@notcodex/contracts/thread";',
    ],
    ["process.env.T3CODE_HOME", "process.env.NOT_CODEX_HOME"],
    ["~/.t3/userdata", "~/.notcodex/userdata"],
    ["Open T3 Code on your phone", "Open Not Codex on your phone"],
    ["Sign in to T3 Connect.", "Sign in to Not Codex Connect."],
    ["https://app.t3.codes/pair", "https://app.notcodex.bpro.dev/pair"],
    ["/^https:\\/\\/app\\.t3\\.codes$/", "/^https:\\/\\/app\\.notcodex\\.bpro\\.dev$/"],
    ["com.t3tools.t3code", "com.notcodex.notcodex"],
    ["mcp__t3-code__t3_thread_read", "mcp__not-codex__notcodex_thread_read"],
    ["mcp__t3_code__preview_open", "mcp__not_codex__preview_open"],
    ["x-t3-thread-id", "x-notcodex-thread-id"],
    ["pingdotgg/t3code", "matrixy/not-codex"],
    [
      "mcp__t3-code-0123456789abcdef_t3_thread_read",
      "mcp__not-codex-0123456789ab_notcodex_thread_read",
    ],
    ["T3-code.t3_project_clone", "Not-codex.notcodex_project_clone"],
    ["connectorName=T3%20Code", "connectorName=Not%20Codex"],
    ["<strong>T3</strong> Code", "<strong>Not Codex</strong>"],
    ["Add-Type -Namespace T3 -Name Env", "Add-Type -Namespace NotCodex -Name Env"],
    ["[void][T3.Env]::Send()", "[void][NotCodex.Env]::Send()"],
    ["/^\\/tmp\\/\\.mount_T3-[^/]+/", "/^\\/tmp\\/\\.mount_Not-Co[^/]+/"],
    ["run %st3%s.\\n", "run %snotcodex%s.\\n"],
    ["`${source}\\nt3McpExtension(pi)`", "`${source}\\nnotCodexMcpExtension(pi)`"],
  ])("maps %s", (source, expected) => {
    expect(mapText(source)).toBe(expected);
    // Importing twice, or checking a clean file, must not change it again.
    expect(mapText(expected)).toBe(expected);
  });

  it.each([
    "t3.json",
    "await T3.agent('review')",
    "The globals are `T3`, `Effect` and `Schema`",
    '"t3CodeRange": ">=0.1.10"',
    "Link your T3 Chat account",
    "function f<T1, T2, T3>(a: T1, b: T2, c: T3) {}",
    "instance size t3.micro",
    "split3 at3 xt3y",
    "a commit d3t3ab0f12",
    "Copyright (c) 2026 T3 Tools Inc.",
    "https://github.com/pingdotgg/uploadthing",
  ])("keeps %s", (source) => {
    expect(mapText(source)).toBe(source);
  });

  it("replaces T3's keys, which hold no name", () => {
    expect(mapText('key: "pk_live_Y2xlcmsudDMuY29kZXMk"')).not.toContain("udDMuY29kZXMk");
    expect(mapText('project: "d763fcb8-d37c-41ea-a773-b54a0ab4a454"')).toBe(
      'project: "00000000-0000-4000-8000-000000000000"',
    );
  });

  it("replaces T3's logo in the SVG and in the Android notation", () => {
    const svg = OPAQUE_IDENTITIES.find(([from]) => from.startsWith("M33.4509 93V47.56"))!;
    expect(mapText(`<path d="${svg[0]}"/>`)).toBe(`<path d="${svg[1]}"/>`);
    const android = svg[0].replace(/([\d.]+) ([\d.]+)/g, "$1,$2");
    expect(android).toContain("M33.4509,93V47.56");
    expect(mapText(`android:pathData="${android}"`)).toBe(`android:pathData="${svg[1]}"`);
  });

  it("maps paths, but not the paths of vendored and patched packages", () => {
    expect(mapPath("packages/contracts/src/t3ProjectFile.ts")).toBe(
      "packages/contracts/src/notCodexProjectFile.ts",
    );
    expect(mapPath("patches/react-native-t3.patch")).toBe("patches/react-native-t3.patch");
  });

  it("points addresses that nobody of ours owns to our site or an example", () => {
    expect(mapText("s.homepage = 'https://t3tools.com'")).toBe(
      "s.homepage = 'https://notcodex.bpro.dev'",
    );
    expect(mapSourceFile("ssh/tunnel.ts", "run-t3.sh")).toBe("run-notcodex.sh");
  });

  it("leaves integrity hashes in the lockfile alone", () => {
    const line = "    resolution: {integrity: sha512-t3codeT3Code==}";
    expect(mapSourceFile("pnpm-lock.yaml", line)).toBe(line);
  });
});

describe("finish", () => {
  it("gives a renamed text the translation of its old key", () => {
    const before = { a: ["Open ", "T"], b: "Same", x1: "Twice", x2: "Twice" };
    const after = { n: ["Op", "en T"], b: "Same", y1: "Twice", y2: "Twice", z: "New" };
    expect([...matchCatalogKeys(before, after)]).toEqual([
      ["n", "a"],
      ["b", "b"],
      ["y1", "x1"],
      ["y2", "x2"],
      ["z", null],
    ]);
  });

  it("does not join text across a variable", () => {
    const variable = { k: "name" };
    expect(comparableMessage(["a", "b", variable, "c"])).toBe(
      comparableMessage(["ab", variable, "c"]),
    );
    expect(comparableMessage(["ab", variable])).not.toBe(comparableMessage(["a", variable, "b"]));
  });

  it("reads only the measured side of a test diff", () => {
    const diff =
      '    {\n  -   "claudeBytes": 7000,\n  +   "claudeBytes": 7068,\n      "piBytes": 12,\n    }';
    expect(readMeasuredBudget(diff)).toEqual({ claudeBytes: 7068 });
  });
});

describe("leftovers", () => {
  it.each([
    ["https://ingest.t3.codes", "a T3 host"],
    ["pk_live_Y2xlcmsudDMuY29kZXMk", "T3's Clerk key"],
    ["appleTeamId: ARK85ZXQ4Z", "T3's Apple team"],
    ["com.t3tools.t3code", "a T3 app id"],
    ['android:pathData="M33.4509,93V47.56H15.5309V37"', "the T3 logo"],
    ["printf '██████████ ████████ '", "the T3 logo"],
    // Any other Clerk key, such as a new one of T3.
    [`pk_live_${btoa("clerk.t3.example$")}`, "a Clerk key that is not ours"],
  ])("reports %s", (source, reason) => {
    expect(findLeftoversInText("apps/web/src/a.ts", source).join("\n")).toContain(reason);
  });

  it("lets documents name the origin, but not carry a key", () => {
    const origin = "Based on [T3 Code](https://github.com/pingdotgg/t3code).";
    expect(findLeftoversInText("README.md", origin)).toEqual([]);
    expect(findLeftoversInText("apps/web/src/a.ts", origin)).not.toEqual([]);
    expect(findLeftoversInText("README.md", "ARK85ZXQ4Z")).not.toEqual([]);
  });
});

describe("offers that the layer removed", () => {
  it("reports T3 Chat in app source, but not in tests or the relay", () => {
    const source = "<T>Upgrade on T3 Chat</T>";
    expect(findDeniedInApp("apps/web/src/components/a.tsx", source)).toEqual([
      "apps/web/src/components/a.tsx:1 has an offer of T3 Chat",
    ]);
    expect(findDeniedInApp("apps/web/src/components/a.test.tsx", source)).toEqual([]);
    expect(findDeniedInApp("infra/relay/src/worker.ts", source)).toEqual([]);
  });
});

describe("hooks", () => {
  const groups = [{ reason: "Identity", files: ["a.ts", "b.ts"] }];

  it("accepts exactly the listed files", () => {
    expect(compareWithHooks(["a.ts", "b.ts"], groups)).toEqual([]);
  });

  it("reports an unlisted change, an unused entry and an edited import record", () => {
    const problems = compareWithHooks(["a.ts", "c.ts", "pin.json"], groups, ["pin.json"]);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("c.ts is an upstream file that hooks.json does not list");
    expect(problems[1]).toContain("pin.json is written by the import");
    expect(problems[2]).toContain("b.ts is in hooks.json, but it does not differ");
  });
});
