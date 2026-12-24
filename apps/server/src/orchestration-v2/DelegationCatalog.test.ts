import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerConfig, layerTest } from "../config.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";
import {
  ProviderTarget,
  DelegationTarget,
  makeDelegationModelPreferences,
  makeDelegationCatalog,
  describeProviders,
  resolveChildSelection,
  allowedModes,
} from "./DelegationCatalog.ts";

const decodeProviderTarget = Schema.decodeUnknownOption(ProviderTarget);
const decodeTarget = Schema.decodeUnknownOption(DelegationTarget);
const instanceId = ProviderInstanceId.make("pi-home");
const model = (n: number): ServerProviderModel => ({
  slug: "model-" + n,
  name: "Model " + n,
  isLegacy: n === 10,
  isCustom: n === 11,
  capabilities: {
    optionDescriptors: [
      { id: "fast", label: "Fast", type: "boolean", currentValue: false },
      {
        id: "effort",
        promptInjectedValues: ["ultrathink"],
        label: "Effort",
        type: "select",
        options: [
          { id: "low", label: "Low", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
          { id: "high", label: "High" },
        ],
      },
    ],
  },
});
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  displayName: "Cafe\u0301",
  auth: { status: "authenticated", email: "private@example.invalid" },
  installed: true,
  enabled: true,
  status: "ready",
  version: null,
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: Array.from({ length: 12 }, (_, i) => model(i)),
  skills: [],
  slashCommands: [],
};
const entries = [{ provider, issue: undefined }];
const inherited = {
  instanceId,
  model: "model-9",
  options: [
    { id: "effort", value: "high" },
    { id: "fast", value: true },
    { id: "obsolete", value: true },
  ],
};
const list = (search?: string) =>
  describeProviders(entries, inherited, ["approval-required"], search);
const select = (options: typeof DelegationTarget.Type.options) =>
  resolveChildSelection(entries, inherited, { options });
describe("delegation catalog", () => {
  it.effect("reads only desktop model preferences and observes edits without a restart", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(config.stateDir, "client-settings.json");
      yield* fs.makeDirectory(config.stateDir, { recursive: true });
      const browser = yield* makeDelegationModelPreferences;
      const desktop = yield* makeDelegationModelPreferences.pipe(
        Effect.provideService(ServerConfig, { ...config, mode: "desktop" }),
      );
      expect(yield* desktop()).toBeUndefined();
      yield* fs.writeFileString(
        file,
        '{"settings":{"favorites":[{"provider":"pi-home","model":"model-9"}],"fontFamilyCode":"Private"}}',
      );
      expect(yield* browser()).toBeUndefined();
      expect(yield* desktop()).toEqual({
        favorites: [{ provider: instanceId, model: "model-9" }],
        providerModelPreferences: {},
      });
      yield* fs.writeFileString(file, '{"favorites":[]}');
      expect(yield* desktop()).toEqual({ favorites: [], providerModelPreferences: {} });
      yield* fs.writeFileString(file, "{");
      expect(yield* desktop()).toBeUndefined();
    }).pipe(
      Effect.provide(
        layerTest("/repo", { prefix: "notcodex-catalog-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );
  it.effect("refreshes missing model IDs and recovers an unhealthy instance without a client", () =>
    Effect.gen(function* () {
      let snapshot = provider;
      let refreshes = 0;
      const live = Layer.mergeAll(
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.sync(() => [snapshot]),
          refreshInstance: () =>
            Effect.sync(() => {
              refreshes++;
              snapshot = { ...provider, models: [...provider.models, model(12)] };
              return [snapshot];
            }),
        }),
        Layer.mock(ProviderService)({
          getInstanceInfo: (id) =>
            Effect.succeed({
              instanceId: id,
              driverKind: provider.driver,
              enabled: true,
              displayName: undefined,
              continuationIdentity: { driverKind: provider.driver, continuationKey: "test" },
            }),
          getCapabilities: () => Effect.succeed({ sessionModelSwitch: "in-session" }),
        }),
      );
      const load = yield* makeDelegationCatalog.pipe(Effect.provide(live));
      yield* load(false, { providerInstanceId: instanceId, model: "model-1" });
      expect(refreshes).toBe(0);
      const target = { providerInstanceId: instanceId, model: "model-12" };
      const fresh = yield* load(false, target);
      expect(resolveChildSelection(fresh, inherited, target)).toEqual({
        instanceId,
        model: "model-12",
      });
      expect(refreshes).toBe(1);
      snapshot = { ...provider, status: "error" };
      expect((yield* load(false))[0]?.issue).toBeUndefined();
      expect(refreshes).toBe(2);
      snapshot = { ...provider, enabled: false };
      expect((yield* load(true))[0]?.issue).toMatch(/disabled/);
      expect(refreshes).toBe(2);
    }),
  );

  it("bounds model lists while preserving current, custom and explicitly searched legacy models", () => {
    const summary = list();
    expect(summary.inheritedOptions).toEqual(inherited.options.slice(0, 2));
    expect(summary.providers[0]?.models.map((m) => m.id)).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7, 9, 11].map((n) => "model-" + n),
    );
    expect(summary.providers[0]?.omittedModels).toBe(2);
    expect(list("cafe model").providers[0]?.omittedModels).toBe(4);
    expect(list("CAFÉ model-10").providers[0]?.models).toEqual([
      {
        id: "model-10",
        label: "Model 10",
        options: [
          { id: "fast", values: [false, true], default: false },
          { id: "effort", values: ["low", "high"], default: "low" },
        ],
      },
    ]);
    expect(summary.providers[0]).not.toHaveProperty("auth");
  });
  it("uses desktop model order and keeps custom and favorite models in the shortlist", () => {
    const result = describeProviders(entries, inherited, ["approval-required"], undefined, {
      favorites: [{ provider: instanceId, model: "Model 10" }],
      providerModelPreferences: {
        [instanceId]: { modelOrder: ["model-8"], hiddenModels: ["model-0", "model-11"] },
      },
    });
    const models = result.providers[0]!.models;
    expect(models[0]?.id).toBe("model-8");
    expect(models.some((m) => m.id === "model-0")).toBe(false);
    expect(models.find((m) => m.id === "model-10")?.favorite).toBe(true);
    expect(models.some((m) => m.id === "model-11")).toBe(true);
  });
  it("matches saved defaults by instance and model and lets explicit options win", () => {
    const target = { model: "Model 2" };
    const project = { ...inherited, model: "model-2" };
    const fallback = { ...project, model: "Model 2", options: [{ id: "effort", value: "low" }] };
    const defaults = [project, fallback];
    expect(resolveChildSelection(entries, inherited, target, undefined, defaults)).toEqual({
      instanceId,
      model: "model-2",
      options: project.options.slice(0, 2),
    });
    expect(
      resolveChildSelection(
        entries,
        inherited,
        { ...target, options: { effort: "low" } },
        undefined,
        defaults,
      ),
    ).toMatchObject({
      options: [...fallback.options, { id: "fast", value: true }],
    });
    expect(
      resolveChildSelection(entries, inherited, { ...target, options: {} }, undefined, defaults),
    ).toMatchObject({ options: [] });
    expect(
      resolveChildSelection(entries, inherited, target, undefined, [null, fallback]),
    ).toMatchObject({ options: fallback.options });
    expect(
      resolveChildSelection(entries, inherited, target, undefined, [
        { ...project, instanceId: ProviderInstanceId.make("elsewhere") },
      ]),
    ).not.toHaveProperty("options");
    expect(
      resolveChildSelection(entries, { instanceId, model: "model-2" }, target, undefined, defaults),
    ).not.toHaveProperty("options");
    expect(
      resolveChildSelection(entries, inherited, { model: "model-3" }, undefined, defaults),
    ).not.toHaveProperty("options");
  });
  it("excludes saved agent modes, prompt values and invalid controls", () => {
    const descriptors = model(2).capabilities!.optionDescriptors!;
    const models = [
      {
        ...model(2),
        capabilities: {
          optionDescriptors: [
            ...descriptors,
            { id: "mode", type: "boolean" as const, label: "Mode" },
            { id: "agent", type: "boolean" as const, label: "Agent" },
          ],
        },
      },
    ];
    for (const value of ["ultrathink", "no-longer-available"]) {
      const saved = {
        instanceId,
        model: "model-2",
        options: [
          { id: "effort", value },
          { id: "mode", value: true },
          { id: "agent", value: true },
          { id: "fast", value: "yes" },
        ],
      };
      expect(
        resolveChildSelection(
          [{ provider: { ...provider, models }, issue: undefined }],
          undefined,
          { providerInstanceId: instanceId, model: "model-2" },
          undefined,
          [saved],
        ),
      ).not.toHaveProperty("options");
    }
  });
  it("merges or clears declared options without carrying them across models", () => {
    expect(select({ fast: false })).toEqual({
      instanceId,
      model: inherited.model,
      options: [
        { id: "effort", value: "high" },
        { id: "fast", value: false },
      ],
    });
    for (const empty of [{}, []])
      expect(select(empty)).toEqual({ instanceId, model: inherited.model, options: [] });
    expect(resolveChildSelection(entries, inherited, { model: "Model 2" })).toEqual({
      instanceId,
      model: "model-2",
    });
    expect(
      select([
        { id: "fast", value: true },
        { id: "fast", value: false },
      ]),
    ).toMatch(/once/);
    for (const bad of [
      { fast: "true" },
      { effort: "bogus" },
      { effort: "ultrathink" },
      { unknown: true },
    ])
      expect(select(bad)).toMatch(/Invalid/);
    expect(decodeTarget({ options: { fast: 42 } })._tag).toBe("None");
    expect(decodeProviderTarget({ environmentId: "other" })._tag).toBe("None");
  });
  it("permits a linked target only on the sending side", () => {
    const selection = { environmentId: "other", projectId: "project", providerInstanceId: "codex" };
    expect(decodeTarget(selection)).toMatchObject({ _tag: "Some", value: selection });
    expect(decodeProviderTarget(selection)._tag).toBe("None");
    expect(decodeTarget({ ...selection, unknown: true })._tag).toBe("None");
    expect(decodeTarget({ ...selection, projectId: "" })._tag).toBe("None");
  });
  it("uses a visible favorite when the user changes providers without choosing a model", () => {
    const source = { ...inherited, instanceId: ProviderInstanceId.make("other") };
    const target = { providerInstanceId: instanceId };
    const favorites = [{ provider: instanceId, model: "model-9" }];
    expect(
      resolveChildSelection(entries, source, target, { favorites, providerModelPreferences: {} }),
    ).toEqual({ instanceId, model: "model-9" });
    expect(
      resolveChildSelection(entries, source, target, {
        favorites,
        providerModelPreferences: {
          [instanceId]: { hiddenModels: ["model-9"], modelOrder: ["model-3"] },
        },
      }),
    ).toEqual({ instanceId, model: "model-3" });
  });
  it("accepts inherited options on custom models with no descriptors without adding options", () => {
    const custom = { ...provider, models: [{ ...model(9), capabilities: null }] };
    const source = [{ provider: custom, issue: undefined }];
    const options = describeProviders(source, inherited, ["approval-required"]).inheritedOptions;
    expect(resolveChildSelection(source, inherited, { options })).toEqual(inherited);
    expect(resolveChildSelection(source, inherited, { options: { effort: "new" } })).toMatch(
      /Invalid/,
    );
  });
  it("preserves explicit model IDs on providers without a catalog and suggests fully qualified names", () => {
    const target = { model: "custom" };
    const source = [{ provider: { ...provider, models: [] }, issue: undefined }];
    expect(resolveChildSelection(source, inherited, target)).toEqual({
      instanceId,
      model: "custom",
    });
    const named = { ...model(13), slug: "vendor/custom" };
    expect(
      resolveChildSelection(
        [{ provider: { ...provider, models: [...provider.models, named] }, issue: undefined }],
        inherited,
        target,
      ),
    ).toMatch(/vendor\/custom/);
  });
  it("prefers the parent account and rejects mismatched drivers, unknown models and unhealthy targets", () => {
    const other = { ...provider, instanceId: ProviderInstanceId.make("pi-work") };
    const all = [{ provider: other, issue: undefined }, ...entries];
    expect(resolveChildSelection(all, inherited, { driverKind: provider.driver })).toMatchObject({
      instanceId,
    });
    expect(resolveChildSelection(all, inherited, { providerInstanceId: other.instanceId })).toEqual(
      { instanceId: other.instanceId, model: "model-0" },
    );
    expect(
      resolveChildSelection(all, inherited, {
        providerInstanceId: instanceId,
        driverKind: ProviderDriverKind.make("codex"),
      }),
    ).toMatch(/different driver/);
    expect(resolveChildSelection(all, inherited, { model: "unknown" })).toMatch(/model-0/);
    expect(resolveChildSelection([{ provider, issue: "disabled" }], inherited)).toBe("disabled");
    expect(allowedModes("full-access", "auto-accept-edits")).toEqual([
      "approval-required",
      "auto-accept-edits",
    ]);
    expect(allowedModes("approval-required", "full-access")).toEqual(["approval-required"]);
  });
});
