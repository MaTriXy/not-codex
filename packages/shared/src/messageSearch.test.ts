import { describe, expect, it } from "vite-plus/test";
import { messageMatcher } from "./messageSearch.ts";
const scoreMessageMatch = (text: string, query: string) => messageMatcher(query)(text);

describe("scoreMessageMatch", () => {
  it("needs short words at a word start and ranks other words found inside words lower", () => {
    const text = `Saved the drafts. ${"More notes. ".repeat(40)}Then enableFTS and Enable FTS.`;
    const fts = scoreMessageMatch(text, "fts");
    expect(fts?.quality).toBe(1);
    expect(text.slice(fts?.offset)).toMatch(/^FTS and/);
    expect(scoreMessageMatch("saved two drafts", "fts")).toBeNull();
    expect(scoreMessageMatch("मुझे किताब चाहिए", "ताब")).toBeNull();
    expect(scoreMessageMatch("⚠️Fix login", "fix")).toEqual({ quality: 1, offset: 2 });
    expect(scoreMessageMatch("कि⚠️Fix", '"⚠️Fix"')).toEqual({ quality: 1, offset: 2 });
    expect(scoreMessageMatch("ฉันมีงาน", "งาน")).toEqual({ quality: 1, offset: 5 });
    expect(scoreMessageMatch("আমি বাংলাদেশে থাকি", "বাংলা")).toEqual({ quality: 0.8, offset: 4 });
    expect(scoreMessageMatch("ช่วยค้นหาไฟล์นี้", "ค้นหา")?.offset).toBe(4);
    expect(scoreMessageMatch("We trust the build", "rust")).toEqual({ quality: 0.3, offset: 4 });
    expect(scoreMessageMatch("Rust and trust", "rust")).toEqual({ quality: 1, offset: 0 });
    expect(scoreMessageMatch("Use the sidebar", '"sidebar"')).toEqual({ quality: 1, offset: 8 });
    expect(scoreMessageMatch("Open Cafe\u0301Tools", "tools")).toEqual({ quality: 1, offset: 10 });
    for (const [text, query, expected] of [
      ["model mode mode", "mode", { quality: 1, offset: 6 }],
      ["xmode model models", "mode", { quality: 0.8, offset: 6 }],
      ["model models", "mode", { quality: 0.8, offset: 0 }],
      ["xmode ymode", "mode", { quality: 0.3, offset: 1 }],
      ["mode mode", "mode", { quality: 1, offset: 0 }],
      ["fts fts", "fts", { quality: 1, offset: 0 }],
      ["the theme", "he", null],
      ["he theme", "he", { quality: 1, offset: 0 }],
      ["notes", "", { quality: 1, offset: 0 }],
      ["", "notes", null],
      ["same same same", "same same", { quality: 1.25, offset: 0 }],
      ["7cafe52bb8 cafe cafe", "cafe", { quality: 1, offset: 11 }],
      ["7cafe52bb8 7cafe52bb8", "7cafe52", { quality: 1, offset: 0 }],
      ["明天部署部署到生产环境", "部署", { quality: 1, offset: 2 }],
      ["gannet’s gannet's", "gannet's", { quality: 1, offset: 9 }],
      ["gannet's gannet’s", "gannet’s", { quality: 1, offset: 0 }],
      // In double quotes, only the words together as typed, as whole words.
      ["the missing osprey files", '"missing osprey files"', { quality: 1.25, offset: 4 }],
      ["Missing osprey\n  files", "“missing osprey files”", { quality: 1.25, offset: 0 }],
      ["missing the osprey files", '"missing osprey files"', null],
      ["osprey files missing", '"missing osprey files"', null],
      // No further apart than the server's index reads.
      [`missing${" ".repeat(17)}osprey files`, '"missing osprey files"', null],
      // Whole words by the rule single words follow.
      ["quickFix JSONSchema", '"fix JSON"', { quality: 1.25, offset: 5 }],
      // Past a place where the phrase only starts a longer word, emoji first or not.
      ["🚀 launching, then 🚀 launch", '"🚀 launch"', { quality: 1.25, offset: 19 }],
      ["changed file", '"file"', { quality: 1, offset: 8 }],
      ["changed files", '"file"', null],
      ["Open किताबें", '"open किताब"', null],
      ["Open शक्\u200Dति", '"open शक्"', null],
      ["フ\u309aロ テスト", '"プロ テスト"', { quality: 1.25, offset: 0 }],
    ] as const) {
      expect(scoreMessageMatch(text, query), `${query} in ${text}`).toEqual(expected);
    }
    // Words written together as typed rank above the same words apart, and
    // the snippet starts where they are together.
    const together = "Run the tests, then vp run dev to check";
    expect(scoreMessageMatch(together, "vp run dev")).toEqual({
      quality: 1.25,
      offset: together.indexOf("vp run dev"),
    });
    // Find searches each paragraph apart, so a blank line parts the words.
    expect(scoreMessageMatch("The alpha\n\nbravo update", "alpha bravo")?.quality).toBe(1.1);
    expect(scoreMessageMatch("The alpha\nbravo update", "alpha bravo")?.quality).toBe(1.25);
    expect(scoreMessageMatch("The alpha\n\nbravo update", '"alpha bravo"')).toBeNull();
    // A heading renders as its own block; a shell comment in fenced code does not.
    expect(scoreMessageMatch("# Quartz\nDiagnostics on", "quartz diagnostics")?.quality).toBe(1.1);
    expect(scoreMessageMatch("~~~\n# install\nnpm i\n~~~", "install npm")?.quality).toBe(1.25);
    // Near each other ranks above far apart.
    expect(scoreMessageMatch("dev notes: vp is slow, run it", "vp run dev")?.quality).toBe(1.1);
    const far = `run the tests. ${"More notes. ".repeat(10)}Then dev mode, then vp`;
    expect(scoreMessageMatch(far, "vp run dev")?.quality).toBe(1);
    expect(scoreMessageMatch("I don\u2019t know why", "don't know")?.quality).toBe(1.25);
    expect(scoreMessageMatch("Le Café open late", "cafe open")?.quality).toBe(1.25);
    expect(scoreMessageMatch("The cafe open late", "café open")?.quality).toBe(1.25);
    // The snippet starts where the words meet, not at an early one.
    const phrase = `The plan. ${"More notes. ".repeat(10)}Since the last fix, the sidebar works`;
    expect(scoreMessageMatch(phrase, "fix the sidebar")?.offset).toBe(phrase.indexOf("fix,"));
    const apart = `The lakebed app. ${"Notes. ".repeat(30)}Lakebed page perf is slow`;
    expect(apart.slice(scoreMessageMatch(apart, "lakebed perf")?.offset)).toMatch(/^Lakebed page/);
    // Only where a word counts: not "fix" in "prefix".
    const prefix = `fix ${"unrelated words ".repeat(40)}prefix has CI`;
    expect(scoreMessageMatch(prefix, "fix ci")?.offset).toBe(0);
    const padding = "padding ".repeat(40);
    const distantFilter = `to ${padding}deploy`;
    expect(scoreMessageMatch(distantFilter, "to deploy")).toEqual({
      quality: 1,
      offset: distantFilter.indexOf("deploy"),
    });
    const nearbyFilter = `deploy early. ${padding}CI pipeline deploy failed`;
    expect(scoreMessageMatch(nearbyFilter, "ci deploy")).toEqual({
      quality: 1,
      offset: nearbyFilter.indexOf("CI pipeline"),
    });
    // A commit SHA is one word: "cafe" inside one does not match, its start does.
    expect(scoreMessageMatch("see commit 7cafe52bb8", "cafe")).toBeNull();
    expect(scoreMessageMatch("see commit 7cafe52bb8", "7cafe52")).toEqual({
      quality: 1,
      offset: 11,
    });
    expect(scoreMessageMatch("7cafe52bb8, then the cafe", "cafe")?.quality).toBe(1);
    // A whole word beats a word prefix: "mode" prefers "mode" over "model".
    expect(scoreMessageMatch("model settings", "mode")?.quality).toBe(0.8);
    expect(scoreMessageMatch("The model and the mode switch", "mode")).toEqual({
      quality: 1,
      offset: 18,
    });
    expect(scoreMessageMatch("v12rc build", "rc")?.quality).toBe(1);
    expect(scoreMessageMatch("Fix the CLIAdapter state", "ada")?.quality).toBe(0.8);
    // Words too short for the index must start a word too.
    expect(scoreMessageMatch("Switch off the connection", "switch on")).toBeNull();
    expect(scoreMessageMatch("Upgrade pnpm 512 today", "pnpm 12")).toBeNull();
    expect(scoreMessageMatch("Upgrade to pnpm12 today", "pnpm 12")?.quality).toBe(1);
    // A word too short to search only narrows, so typing the next word
    // ("nvme s") does not reorder results; written together still counts.
    expect(scoreMessageMatch("Fix circle rendering", "fix ci")?.quality).toBe(1);
    expect(scoreMessageMatch("Fix CI failures", "fix ci")?.quality).toBe(1.25);
    expect(scoreMessageMatch("Upgrade pnpm 123 today", "pnpm 12")?.quality).toBe(1);
    expect(scoreMessageMatch("Rename the file to index.ts", ".ts")?.quality).toBe(1);
  });
});
