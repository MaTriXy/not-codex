// Reserved for OpenKritt: its schemas, RPCs and scopes. `rpc.ts` already merges every export.
import * as RpcGroup from "effect/rpc/RpcGroup";

export const OpenKrittRpcGroup = RpcGroup.make();

export const OPEN_KRITT_QUERY_SCOPES = {} as const;
export const OPEN_KRITT_COMMAND_SCOPES = {} as const;
