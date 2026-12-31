import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { describe, expect, it } from "vite-plus/test";

import { WsRpcGroup } from "../rpc.ts";
import { LOOP_SPEC_MAX_LENGTH, LoopyRunInput, LoopyVerifyInput } from "./loopy.ts";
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

  it("lists 50 runs when the client names no limit", () => {
    expect(decodeListRuns({})).toEqual({ limit: 50 });
  });
});
