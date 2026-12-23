import { ProviderDriverKind } from "@notcodex/contracts";
import { buildSlashCommandItems } from "./composerSlashCommands";

import { describe, expect, it } from "vite-plus/test";

import { scoreSlashSkillQuery } from "@notcodex/client-runtime/providerSkills";

describe("scoreSlashSkillQuery", () => {
  it("matches decomposed and composed text alike", () => {
    const skill = {
      name: "hangul-review",
      path: "/tmp/hangul-review/SKILL.md",
      enabled: true,
      displayName: "한글 리뷰".normalize("NFD"),
      description: "Café notes",
    };

    expect(scoreSlashSkillQuery(skill, "skill:한글")).not.toBeNull();
    expect(scoreSlashSkillQuery(skill, "café".normalize("NFD"))).not.toBeNull();
  });

  it("fuzzy-matches skill names and display names, ranking prefix matches first", () => {
    const skill = {
      name: "deploy-prod",
      path: "/tmp/deploy-prod/SKILL.md",
      enabled: true,
      displayName: "Ship Production",
    };

    expect(scoreSlashSkillQuery(skill, "dpl")).not.toBeNull();
    expect(scoreSlashSkillQuery(skill, "shpp")).not.toBeNull();
    expect(scoreSlashSkillQuery(skill, "deploy")).toBeLessThan(scoreSlashSkillQuery(skill, "dpl")!);
  });
});

const provider = {
  driver: ProviderDriverKind.make("codex"),
  slashCommands: [{ name: "feedback" }, { name: "review" }],
  skills: [
    { name: "browser", path: "/browser", enabled: true, description: "Review a page" },
    { name: "review", path: "/review", enabled: true },
    { name: "disabled", path: "/disabled", enabled: false },
  ],
};

it("exposes one clear action on supported threads and preserves provider commands on old servers", () => {
  const advertised = { ...provider, slashCommands: [{ name: "clear" }] };
  const commands = (fresh: boolean) =>
    buildSlashCommandItems("clear", advertised, true, false, 0, false, fresh).map(
      (item) => item.id,
    );
  expect(commands(false)).toEqual(["pcmd:clear"]);
  expect(commands(true)).toEqual(["cmd:clear"]);
  expect(buildSlashCommandItems("clear", provider, false, false, 0, false, true)).toEqual([]);
});

it("shows only available actions and enabled skills on a new task", () => {
  expect(buildSlashCommandItems("", provider, false, false).map((item) => item.id)).toEqual([
    "cmd:model",
    "pcmd:review",
    "skill:browser",
    "skill:review",
  ]);
  expect(buildSlashCommandItems("", provider, true, true).map((item) => item.id)).toEqual([
    "cmd:model",
    "cmd:plan",
    "cmd:default",
    "pcmd:feedback",
    "pcmd:review",
    "skill:browser",
    "skill:review",
  ]);
});

it("keeps provider commands and ranks exact skill names above descriptions", () => {
  expect(buildSlashCommandItems("review", provider, false, false).map((item) => item.id)).toEqual([
    "pcmd:review",
    "skill:review",
    "skill:browser",
  ]);
  expect(
    buildSlashCommandItems("skill:review", provider, false, false).map((item) => item.id),
  ).toEqual(["skill:review", "skill:browser"]);
});

it("keeps provider and built-in commands but excludes slash skills on later lines", () => {
  expect(buildSlashCommandItems("", provider, false, false, 8).map((item) => item.id)).toEqual([
    "cmd:model",
    "pcmd:review",
  ]);
});

describe("side chat shortcuts", () => {
  it("offers leading commands only in supported parent threads without requiring plan mode", () => {
    expect(
      buildSlashCommandItems("sid", null, true, false, 0, true).map((item) => item.label),
    ).toEqual(["/side"]);
    expect(
      buildSlashCommandItems("bt", null, true, false, 0, true).map((item) => item.label),
    ).toEqual(["/btw"]);
    expect(buildSlashCommandItems("sid", null, true, true, 1, true)).toEqual([]);
    expect(buildSlashCommandItems("sid", null, false, true, 0, true)).toEqual([]);
    expect(buildSlashCommandItems("sid", null, true, true)).toEqual([]);
  });
});
