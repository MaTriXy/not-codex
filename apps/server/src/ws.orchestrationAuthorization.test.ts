import {
  AuthOrchestrationOperateScope,
  WS_METHODS,
  AuthOrchestrationReadScope,
  ORCHESTRATION_WS_METHODS,
} from "@notcodex/contracts";
import { expect, it } from "vite-plus/test";
import { rpcRequiredScopeForMethod } from "./ws.ts";

it("requires orchestration read access for linked task output", () => {
  expect(rpcRequiredScopeForMethod(ORCHESTRATION_WS_METHODS.subscribeLinkedTaskOutput)).toBe(
    AuthOrchestrationReadScope,
  );
});

it("requires orchestration read access to fetch provider run history", () => {
  expect(rpcRequiredScopeForMethod(ORCHESTRATION_WS_METHODS.getRunHistory)).toBe(
    AuthOrchestrationReadScope,
  );
});

it("requires operate access to inspect native agent files", () => {
  expect(rpcRequiredScopeForMethod(WS_METHODS.toolsAgentMcpServers)).toBe(
    AuthOrchestrationOperateScope,
  );
});
