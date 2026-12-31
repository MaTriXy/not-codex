import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { describe, expect, it } from "vite-plus/test";

import { WsRpcGroup } from "../rpc.ts";
import { LOOP_SPEC_MAX_LENGTH, LoopyRunInput, LoopyVerifyInput } from "./loopy.ts";
import { OpenKrittConfigureInput, OpenKrittLaunchInput } from "./openKritt.ts";
import { INTEGRATIONS_RPC_SCOPES, IntegrationsRpcGroup } from "./rpc.ts";
import { IntegrationListRunsInput, IntegrationRunInput } from "./runs.ts";

const decodeListRuns = Schema.decodeSync(IntegrationListRunsInput);

describe("integration contracts", () => {
  it("serves every integration RPC on the shared socket, with a scope", () => {
    const tags = [...IntegrationsRpcGroup.requests.keys()].toSorted();
    expect(Struct.keys(INTEGRATIONS_RPC_SCOPES).toSorted()).toEqual(tags);
    expect(tags.filter((tag) => !WsRpcGroup.requests.has(tag))).toEqual([]);
  });

  it("limits what a client can send", () => {
    const accepts = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) =>
      Schema.decodeUnknownExit(schema)(value)._tag === "Success";
    expect(accepts(LoopyVerifyInput, { yaml: "a".repeat(LOOP_SPEC_MAX_LENGTH) })).toBe(true);
    expect(accepts(LoopyVerifyInput, { yaml: "a".repeat(LOOP_SPEC_MAX_LENGTH + 1) })).toBe(false);
    // Run ids name files and secrets.
    expect(accepts(IntegrationRunInput, { id: "loopy-1" })).toBe(true);
    expect(accepts(IntegrationRunInput, { id: "../loopy" })).toBe(false);
    const run = {
      requestId: "request-1",
      projectId: "project-1",
      yaml: "id: x",
      modelSelection: { instanceId: "codex", model: "gpt-5" },
      runtimeMode: "auto-accept-edits",
      stepTimeoutMinutes: 30,
    };
    expect(accepts(LoopyRunInput, run)).toBe(true);
    expect(accepts(LoopyRunInput, { ...run, stepTimeoutMinutes: 241 })).toBe(false);
    expect(accepts(LoopyRunInput, { ...run, requestId: "a/b" })).toBe(false);
  });

  it("limits what a client can send to Open Kritt", () => {
    const accepts = Schema.is(OpenKrittLaunchInput);
    const launch = {
      requestId: "request-1",
      projectId: "project-1",
      source: { kind: "remote", repoFull: "owner/name", commitSha: "a".repeat(40) },
      configuration: {
        workflowId: "1",
        postScriptIds: ["1"],
        agentSkillIds: [],
        severityRankerId: "1",
        providerId: "openrouter",
        modelId: "vendor/model",
        thinkingEffort: "medium",
        jobLimit: 1,
      },
    };
    expect(accepts(launch)).toBe(true);
    expect(accepts({ ...launch, source: { ...launch.source, commitSha: "main" } })).toBe(false);
    expect(accepts({ ...launch, source: { ...launch.source, repoFull: "../x/y" } })).toBe(false);
    expect(accepts({ ...launch, source: { kind: "local", snapshotId: "/etc" } })).toBe(false);
    const { configuration } = launch;
    expect(accepts({ ...launch, configuration: { ...configuration, jobLimit: 0 } })).toBe(false);

    const configures = Schema.is(OpenKrittConfigureInput);
    expect(configures({ settings: { allowedPrivateAddresses: ["10.0.0.0/8"] } })).toBe(true);
    // A name can point to another address after it was checked.
    expect(configures({ settings: { allowedPrivateAddresses: ["kritt.local"] } })).toBe(false);
    expect(configures({ settings: { snapshotRoot: "relative" } })).toBe(false);
  });

  it("lists 50 runs when the client names no limit", () => {
    expect(decodeListRuns({})).toEqual({ limit: 50 });
  });
});
