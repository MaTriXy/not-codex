import type { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import { OrchestratorMcpFailure } from "@notcodex/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Loopy from "../../../integrations/loopy/authoring.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LoopyToolkit } from "./tools.ts";

const toFailure = (error: IntegrationRequestError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.reason });

export const layer = McpToolAccess.toLayer(LoopyToolkit, {
  notcodex_loop_guide: McpToolAccess.reads(() => Effect.succeed(Loopy.guide)),
  notcodex_loop_new: McpToolAccess.reads((input) =>
    Loopy.newSpec(input).pipe(Effect.mapError(toFailure)),
  ),
  notcodex_loop_infer: McpToolAccess.reads((input) =>
    Loopy.infer(input).pipe(Effect.mapError(toFailure)),
  ),
  notcodex_loop_verify: McpToolAccess.reads(({ yaml }) =>
    Loopy.check(yaml).pipe(
      Effect.map(({ result }) => result),
      Effect.mapError(toFailure),
    ),
  ),
});
