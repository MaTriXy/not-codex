// Reserved for LoopAny: its schemas, RPCs and scopes. `rpc.ts` already merges every export.
import * as RpcGroup from "effect/rpc/RpcGroup";

export const LoopAnyRpcGroup = RpcGroup.make();

export const LOOPANY_QUERY_SCOPES = {} as const;
export const LOOPANY_COMMAND_SCOPES = {} as const;
