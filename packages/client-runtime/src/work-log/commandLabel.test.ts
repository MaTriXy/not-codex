import { describe, expect, it } from "vite-plus/test";
import { commandProgramName } from "./commandLabel.ts";

describe("commandProgramName", () => {
  it.each([
    ["pnpm test --filter web", "pnpm"],
    ["TOKEN=hidden /usr/bin/env -u PATH sudo -u developer /usr/bin/git status", "git"],
    ['env -S "pnpm test"', "pnpm"],
    [String.raw`"C:\Program Files\Node\node.exe" index.js`, "node.exe"],
    ["sudo --unknown option command", null],
    ["env -S", null],
    ["env KEY=value", null],
    ["'unterminated", null],
  ])("identifies the program without exposing arguments in %s", (command, name) => {
    expect(commandProgramName(command)).toBe(name);
  });
});
