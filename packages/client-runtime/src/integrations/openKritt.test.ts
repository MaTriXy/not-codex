import type { OpenKrittCatalog } from "@notcodex/contracts/integrations/openKritt";
import { expect, it } from "vite-plus/test";

import { initialScanConfiguration, isLocalKrittAddress, parseScanExtra } from "./openKritt.ts";

const item = (id: string) => ({ id, name: `Name ${id}` });
const catalog: OpenKrittCatalog = {
  workflows: [item("w1"), item("w2")],
  postScripts: [item("p1"), item("p2")],
  agentSkills: [item("s1")],
  severityRankers: [item("r1")],
  modelProviders: [
    { ...item("codex"), models: [{ id: "gpt", name: "GPT" }] },
    { ...item("openrouter"), models: [] },
  ],
};

it("starts from the newest scan, without what Open Kritt no longer has", () => {
  const first = initialScanConfiguration(catalog, []);
  expect(first).toEqual({
    workflowId: "w1",
    postScriptIds: ["p1"],
    agentSkillIds: [],
    severityRankerId: "r1",
    providerId: "codex",
    modelId: "gpt",
    thinkingEffort: "default",
    jobLimit: 1,
  });
  const last = {
    ...first,
    workflowId: "w2",
    postScriptIds: ["gone", "p2"],
    agentSkillIds: ["s1", "gone"],
    severityRankerId: "gone",
    providerId: "openrouter",
    modelId: "vendor/model",
    jobLimit: 4,
    scope: "src",
  };
  expect(initialScanConfiguration(catalog, [{ configuration: last }])).toEqual({
    ...last,
    postScriptIds: ["p2"],
    agentSkillIds: ["s1"],
    severityRankerId: "r1",
  });
  const lostProvider = { ...last, providerId: "gone", harness: "cursor" } as const;
  const next = initialScanConfiguration(catalog, [{ configuration: lostProvider }]);
  expect([next.providerId, next.modelId, next.harness]).toEqual(["codex", "gpt", undefined]);
});

it("reads extra values, one on each line", () => {
  expect(parseScanExtra("chain = cosmos\n\nurl=a=b")).toEqual({ chain: "cosmos", url: "a=b" });
  expect(parseScanExtra("no value")).toBeNull();
  expect(parseScanExtra("=x")).toBeNull();
});

it("knows the addresses of the same computer", () => {
  expect(
    ["http://localhost:3000", "http://127.0.0.1", "http://[::1]:1"].every(isLocalKrittAddress),
  ).toBe(true);
  expect(
    ["https://127.0.0.1.example.com", "https://kritt.example", "x"].some(isLocalKrittAddress),
  ).toBe(false);
});
