import { expect, it } from "vite-plus/test";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@notcodex/contracts";
import { applyServerSettingsPatch, resolveDisabledSkills } from "@notcodex/shared/serverSettings";
import { providerForSkillMenu } from "./providerSkills.ts";

const projectId = ProjectId.make("alpha");
const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("claude"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "unknown" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  skills: ["lint", "review", "Lint"].map((name) => ({ name, path: "/" + name, enabled: true })),
  slashCommands: [{ name: "lint" }, { name: "clear" }],
};

it("hides duplicate skill paths and slash aliases without removing native commands or changing history", () => {
  const settings = { ...DEFAULT_SERVER_SETTINGS, disabledSkills: ["Lint", "clear"] };
  const menu = providerForSkillMenu(provider, settings, projectId);
  expect(menu?.skills.map((s) => s.name)).toEqual(["review"]);
  expect(menu?.slashCommands).toEqual([{ name: "clear" }]);
  expect(provider.skills).toHaveLength(3);
  expect(
    providerForSkillMenu(provider, settings, projectId, { skills: { LINT: true } })?.skills,
  ).toEqual(provider.skills);
});

it("keeps project and thread switches independent when a device setting changes", () => {
  const patch = (name: string, enabled: boolean | null, project = false) => ({
    setSkill: { name, enabled, ...(project ? { projectId } : {}) },
  });
  let settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch("Review", false));
  settings = applyServerSettingsPatch(settings, patch("review", true, true));
  settings = applyServerSettingsPatch(settings, patch("lint", false, true));
  expect(resolveDisabledSkills(settings, ProjectId.make("beta"))).toEqual(["Review"]);
  expect(resolveDisabledSkills(settings, projectId)).toEqual(["lint"]);
  expect(
    resolveDisabledSkills(settings, projectId, { skills: { LINT: true, review: false } }),
  ).toEqual(["review"]);
  settings = applyServerSettingsPatch(settings, patch("REVIEW", null, true));
  expect(resolveDisabledSkills(settings, projectId)).toEqual(["Review", "lint"]);
  settings = applyServerSettingsPatch(settings, patch("LINT", null, true));
  expect(settings.projectSettingsOverrides[projectId]).toBeUndefined();
  settings = applyServerSettingsPatch(settings, patch("review", true));
  expect(resolveDisabledSkills(settings, projectId)).toEqual([]);
});
