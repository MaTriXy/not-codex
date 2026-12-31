import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { IntegrationListResult, IntegrationRequestError } from "./base.ts";
import { LOOPANY_COMMAND_SCOPES, LOOPANY_QUERY_SCOPES, LoopAnyRpcGroup } from "./loopany.ts";
import { LOOPY_COMMAND_SCOPES, LOOPY_QUERY_SCOPES, LoopyRpcGroup } from "./loopy.ts";
import {
  OPEN_KRITT_COMMAND_SCOPES,
  OPEN_KRITT_QUERY_SCOPES,
  OpenKrittRpcGroup,
} from "./openKritt.ts";
import {
  IntegrationListRunsInput,
  IntegrationListRunsResult,
  IntegrationRetryRunInput,
  IntegrationRunDetail,
  IntegrationRunInput,
  IntegrationRunResult,
} from "./runs.ts";

export const INTEGRATIONS_WS_METHODS = {
  list: "integrations.list",
  listRuns: "integrations.runs.list",
  getRun: "integrations.runs.get",
  cancelRun: "integrations.runs.cancel",
  resumeRun: "integrations.runs.resume",
  retryRun: "integrations.runs.retry",
} as const;

const error = Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]);

/** The RPCs that every integration shares. Each integration adds a group of its own. */
export const IntegrationsSharedRpcGroup = RpcGroup.make(
  Rpc.make(INTEGRATIONS_WS_METHODS.list, {
    payload: Schema.Struct({}),
    success: IntegrationListResult,
    error,
  }),
  Rpc.make(INTEGRATIONS_WS_METHODS.listRuns, {
    payload: IntegrationListRunsInput,
    success: IntegrationListRunsResult,
    error,
  }),
  Rpc.make(INTEGRATIONS_WS_METHODS.getRun, {
    payload: IntegrationRunInput,
    success: IntegrationRunDetail,
    error,
  }),
  Rpc.make(INTEGRATIONS_WS_METHODS.cancelRun, {
    payload: IntegrationRunInput,
    success: IntegrationRunResult,
    error,
  }),
  Rpc.make(INTEGRATIONS_WS_METHODS.resumeRun, {
    payload: IntegrationRunInput,
    success: IntegrationRunResult,
    error,
  }),
  Rpc.make(INTEGRATIONS_WS_METHODS.retryRun, {
    payload: IntegrationRetryRunInput,
    success: IntegrationRunResult,
    error,
  }),
);

/** Merged into `WsRpcGroup`. */
export const IntegrationsRpcGroup = IntegrationsSharedRpcGroup.merge(
  LoopyRpcGroup,
  LoopAnyRpcGroup,
  OpenKrittRpcGroup,
);

/** Spread into `RPC_REQUIRED_SCOPES`. Only the server checks these. */
export const INTEGRATIONS_QUERY_SCOPES = {
  [INTEGRATIONS_WS_METHODS.list]: AuthOrchestrationReadScope,
  [INTEGRATIONS_WS_METHODS.listRuns]: AuthOrchestrationReadScope,
  [INTEGRATIONS_WS_METHODS.getRun]: AuthOrchestrationReadScope,
  ...LOOPY_QUERY_SCOPES,
  ...LOOPANY_QUERY_SCOPES,
  ...OPEN_KRITT_QUERY_SCOPES,
} as const;

/** Spread into `CLIENT_GUARDED_RPC_SCOPES`, which both the client and the server check. */
export const INTEGRATIONS_COMMAND_SCOPES = {
  [INTEGRATIONS_WS_METHODS.cancelRun]: AuthOrchestrationOperateScope,
  [INTEGRATIONS_WS_METHODS.resumeRun]: AuthOrchestrationOperateScope,
  [INTEGRATIONS_WS_METHODS.retryRun]: AuthOrchestrationOperateScope,
  ...LOOPY_COMMAND_SCOPES,
  ...LOOPANY_COMMAND_SCOPES,
  ...OPEN_KRITT_COMMAND_SCOPES,
} as const;

export const INTEGRATIONS_RPC_SCOPES = {
  ...INTEGRATIONS_QUERY_SCOPES,
  ...INTEGRATIONS_COMMAND_SCOPES,
} as const;
