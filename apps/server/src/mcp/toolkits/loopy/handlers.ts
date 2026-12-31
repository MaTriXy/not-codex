import type { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import { OrchestratorMcpFailure } from "@notcodex/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Loopy from "../../../integrations/loopy/authoring.ts";
import { LoopyAuthoring } from "../../../integrations/loopy/LoopyAuthoring.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LoopyToolkit } from "./tools.ts";

const toFailure = Effect.mapError(
  (error: IntegrationRequestError) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason }),
);

export const layer = McpToolAccess.toLayer(
  LoopyToolkit,
  Effect.gen(function* () {
    const { check, infer } = yield* LoopyAuthoring;
    return {
      notcodex_loop_guide: McpToolAccess.reads(() => Effect.succeed(Loopy.guide)),
      notcodex_loop_new: McpToolAccess.reads((input) => Loopy.newSpec(input).pipe(toFailure)),
      notcodex_loop_infer: McpToolAccess.reads((input) => infer(input).pipe(toFailure)),
      notcodex_loop_verify: McpToolAccess.reads((input) => check(input).pipe(toFailure)),
    };
  }),
);
