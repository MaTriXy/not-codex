import { ProviderInstanceId } from "@notcodex/contracts";
import { describe, expect, it } from "vite-plus/test";
import { scheduledTaskDefaultModel } from "./scheduledTaskModel.ts";

const alpha = ProviderInstanceId.make("codex");
const beta = ProviderInstanceId.make("codex_work");
const catalog = [
  { instanceId: alpha, models: [{ slug: "default", isDefault: true }], hiddenModels: [] },
  { instanceId: beta, models: [{ slug: "first" }, { slug: "second" }], hiddenModels: ["hidden"] },
];
const project = {
  instanceId: beta,
  model: "second",
  options: [{ id: "reasoningEffort", value: "high" }],
};
const device = { instanceId: alpha, model: "default" };
const hidden = { ...project, model: "hidden" };

describe("scheduled task model", () => {
  it("preserves project instance and options before consulting the device", () => {
    expect(scheduledTaskDefaultModel(catalog, project, device)).toEqual(project);
  });
  it("prefers an available device choice over a hidden or missing project choice", () => {
    expect(scheduledTaskDefaultModel(catalog, hidden, device)).toEqual(device);
    expect(scheduledTaskDefaultModel(catalog, null, device)).toEqual(device);
    expect(scheduledTaskDefaultModel(catalog, { ...project, model: "missing" }, device)).toEqual(
      device,
    );
  });
  it("keeps a hidden default on its instance without copying its options", () => {
    expect(scheduledTaskDefaultModel(catalog, hidden, null)).toEqual({
      instanceId: beta,
      model: "first",
    });
    expect(scheduledTaskDefaultModel(catalog, null, hidden)).toEqual({
      instanceId: beta,
      model: "first",
    });
  });
  it("uses the first listed default and handles an empty catalog", () => {
    expect(scheduledTaskDefaultModel(catalog.toReversed(), null, null)).toEqual(device);
    expect(scheduledTaskDefaultModel([], project, device)).toBeNull();
  });
});
