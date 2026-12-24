import { describe, expect, it } from "vite-plus/test";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelCapabilities,
} from "@notcodex/contracts";

import {
  applyClaudePromptEffortPrefix,
  buildProviderOptionSelectionsFromDescriptors,
  createModelCapabilities,
  createModelSelection,
  canUpdateLiveClaudeModel,
  modelSelectionsEqual,
  needsProviderHandoff,
  pendingHandoffLabel,
  restartProviderOptions,
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
  getProviderOptionDescriptors,
  getProviderOptionBooleanSelectionValue,
  getProviderOptionStringSelectionValue,
  normalizeModelSlug,
} from "./model.ts";

const codexCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High", isDefault: true },
      ],
      currentValue: "high",
    },
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

const claudeCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      currentValue: "high",
      promptInjectedValues: ["ultrathink"],
    },
    {
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      options: [
        { id: "200k", label: "200k" },
        { id: "1m", label: "1M", isDefault: true },
      ],
      currentValue: "1m",
    },
  ],
});

describe("descriptor helpers", () => {
  it("applies selection values to capability descriptors", () => {
    expect(
      getProviderOptionDescriptors({
        caps: claudeCaps,
        selections: [
          { id: "effort", value: "medium" },
          { id: "contextWindow", value: "200k" },
        ],
      }),
    ).toEqual([
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
        ],
        currentValue: "medium",
        promptInjectedValues: ["ultrathink"],
      },
      {
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        options: [
          { id: "200k", label: "200k" },
          { id: "1m", label: "1M", isDefault: true },
        ],
        currentValue: "200k",
      },
    ]);
  });

  it("builds wire-format option selections from descriptors", () => {
    const descriptors = getProviderOptionDescriptors({
      caps: codexCaps,
      selections: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });

    expect(buildProviderOptionSelectionsFromDescriptors(descriptors)).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);
  });

  it("stores option selection arrays in model selections", () => {
    expect(
      createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ]),
    ).toEqual({
      instanceId: "codex",
      model: "gpt-5.4",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });
  });

  it("reads typed option selection values", () => {
    const selection = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);

    expect(getProviderOptionStringSelectionValue(selection.options, "reasoningEffort")).toBe(
      "high",
    );
    expect(getProviderOptionStringSelectionValue(selection.options, "fastMode")).toBeUndefined();
    expect(getProviderOptionBooleanSelectionValue(selection.options, "fastMode")).toBe(true);
    expect(
      getProviderOptionBooleanSelectionValue(selection.options, "reasoningEffort"),
    ).toBeUndefined();
    expect(getModelSelectionStringOptionValue(selection, "reasoningEffort")).toBe("high");
    expect(getModelSelectionBooleanOptionValue(selection, "fastMode")).toBe(true);
  });
});

describe("model slug normalization", () => {
  it("expands the current Claude Opus alias to Claude Opus 5", () => {
    const claude = ProviderDriverKind.make("claudeAgent");

    expect(normalizeModelSlug("opus", claude)).toBe("claude-opus-5");
    expect(normalizeModelSlug("opus-5", claude)).toBe("claude-opus-5");
    expect(normalizeModelSlug("claude-opus-5.0", claude)).toBe("claude-opus-5");
    expect(normalizeModelSlug("claude-opus-5-0", claude)).toBe("claude-opus-5");
  });
});

describe("applyClaudePromptEffortPrefix", () => {
  it("keeps slash commands intact when ultrathink is selected", () => {
    expect(applyClaudePromptEffortPrefix("/compact", "ultrathink")).toBe("/compact");
    expect(applyClaudePromptEffortPrefix(" /compact keep recent errors ", "ultrathink")).toBe(
      "/compact keep recent errors",
    );
    expect(applyClaudePromptEffortPrefix(" /review src/model.ts ", "ultrathink")).toBe(
      "/review src/model.ts",
    );
    expect(applyClaudePromptEffortPrefix("/plugin:skill run", "ultrathink")).toBe(
      "/plugin:skill run",
    );
  });

  it("still adds the ultrathink prefix to ordinary prompts", () => {
    expect(applyClaudePromptEffortPrefix("Investigate this failure", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate this failure",
    );
    expect(applyClaudePromptEffortPrefix("/home/user/app.ts crashed", "ultrathink")).toBe(
      "Ultrathink:\n/home/user/app.ts crashed",
    );
  });
});

it("restricts live model picks to the same running or ready Claude instance", () => {
  const instanceId = ProviderInstanceId.make("team-claude");
  const modelSelection = { instanceId, model: "old" };
  const next = { instanceId, model: "new" };
  const session = {
    providerName: "claudeAgent",
    providerInstanceId: instanceId,
    status: "running",
  } as const;
  const thread = { session, modelSelection };
  expect(canUpdateLiveClaudeModel(thread, next)).toBe(true);
  expect(
    canUpdateLiveClaudeModel({ ...thread, session: { ...session, status: "ready" } }, next),
  ).toBe(true);
  expect(canUpdateLiveClaudeModel({ ...thread, session: null }, next)).toBe(false);
  expect(
    canUpdateLiveClaudeModel({ ...thread, session: { ...session, status: "stopped" } }, next),
  ).toBe(false);
  expect(
    canUpdateLiveClaudeModel({ ...thread, session: { ...session, providerName: "codex" } }, next),
  ).toBe(false);
  const other = { ...next, instanceId: ProviderInstanceId.make("other") };
  expect(canUpdateLiveClaudeModel(thread, other)).toBe(false);
  expect(canUpdateLiveClaudeModel({ ...thread, modelSelection: other }, next)).toBe(false);
  expect(
    canUpdateLiveClaudeModel(
      { ...thread, session: { ...session, providerInstanceId: other.instanceId } },
      next,
    ),
  ).toBe(false);
});

it("compares complete model selections independent of option ordering", () => {
  const left = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
    { id: "reasoningEffort", value: "high" },
    { id: "fastMode", value: true },
  ]);
  const reordered = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
    { id: "fastMode", value: true },
    { id: "reasoningEffort", value: "high" },
  ]);

  expect(modelSelectionsEqual(left, reordered)).toBe(true);
  expect(
    modelSelectionsEqual(left, {
      ...reordered,
      options: [
        { id: "fastMode", value: true },
        { id: "reasoningEffort", value: "medium" },
      ],
    }),
  ).toBe(false);
  expect(modelSelectionsEqual(left, { ...reordered, model: "gpt-5.5" })).toBe(false);
});

describe("provider handoff", () => {
  const shared = { driver: ProviderDriverKind.make("codex"), continuation: { groupKey: "home" } };
  const home = { ...shared, instanceId: ProviderInstanceId.make("home") };
  const alias = { ...shared, instanceId: ProviderInstanceId.make("alias") };
  const work = {
    ...shared,
    instanceId: ProviderInstanceId.make("work"),
    continuation: { groupKey: "work" },
  };
  const other = {
    ...shared,
    instanceId: ProviderInstanceId.make("other"),
    driver: ProviderDriverKind.make("claudeAgent"),
  };
  const providers = [home, alias, work, other];
  it("previews only a committed switch with completed history and a known destination", () => {
    const thread = {
      session: { providerInstanceId: home.instanceId },
      providerSwitchTarget: work.instanceId,
      latestTurn: { state: "completed" },
    };
    const entries = providers.map((p) => ({ ...p, displayName: "Codex" }));
    expect(pendingHandoffLabel(thread, entries)).toBe("Context handoff pending · home → work");
    expect(pendingHandoffLabel({ ...thread, latestTurn: null }, entries)).toBeNull();
    expect(
      pendingHandoffLabel({ ...thread, latestTurn: { state: "running" } }, entries),
    ).toBeNull();
    expect(pendingHandoffLabel({ ...thread, providerSwitchTarget: null }, entries)).toBeNull();
    expect(
      pendingHandoffLabel({ ...thread, session: { providerInstanceId: work.instanceId } }, entries),
    ).toBeNull();
    expect(pendingHandoffLabel(thread, [])).toBeNull();
  });
  it("offers only ready destinations and identifies their chosen model", () => {
    const ready = {
      ...work,
      displayName: "Work",
      enabled: true,
      installed: true,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      models: [
        { slug: "old", name: "Old", isCustom: false, capabilities: null },
        { slug: "new", name: "New", isDefault: true, isCustom: false, capabilities: null },
      ],
    };
    expect(
      restartProviderOptions(
        [
          ready,
          { ...ready, ...home },
          { ...ready, ...other, installed: false },
          { ...ready, ...alias, availability: "unavailable" },
          { ...ready, status: "error" },
          { ...ready, models: [] },
          { ...ready, auth: { status: "unauthenticated" } },
        ],
        home.instanceId,
      ),
    ).toEqual([
      {
        sourceProviderInstanceId: home.instanceId,
        selection: { instanceId: work.instanceId, model: "new" },
        label: "Work (work) · New",
      },
    ]);
  });
  it("keeps compatible instance switches on native resume", () => {
    expect(needsProviderHandoff(providers, home.instanceId, home.instanceId)).toBe(false);
    expect(needsProviderHandoff(providers, home.instanceId, alias.instanceId)).toBe(false);
  });
  it("requires confirmation across providers, accounts and unknown continuation groups", () => {
    expect(needsProviderHandoff(providers, home.instanceId, work.instanceId)).toBe(true);
    expect(needsProviderHandoff(providers, home.instanceId, other.instanceId)).toBe(true);
    expect(needsProviderHandoff([], home.instanceId, alias.instanceId)).toBe(true);
  });
});
