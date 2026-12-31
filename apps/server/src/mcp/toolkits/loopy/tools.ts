import {
  LoopyGuide,
  LoopyInferInput,
  LoopyInferResult,
  LoopyNewInput,
  LoopyNewResult,
  LoopyVerifyInput,
  LoopyVerifyResult,
} from "@notcodex/contracts/integrations/loopy";
import { OrchestratorMcpFailure } from "@notcodex/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

const shared = { failure: OrchestratorMcpFailure, failureMode: "return" as const };

const readOnly = <A extends Tool.Any>(tool: A, title: string): A =>
  tool
    .annotate(Tool.Title, title)
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false) as A;

export const LoopyToolkit = Toolkit.make(
  readOnly(
    Tool.make("notcodex_loop_guide", {
      ...shared,
      description:
        "Read how to write a Monkey D. Loopy LoopSpec, what this app lets a loop do, and the recipes and blueprints to start from. Call this before you write a loop.",
      success: LoopyGuide,
    }),
    "Read the loop guide",
  ),
  readOnly(
    Tool.make("notcodex_loop_new", {
      ...shared,
      description:
        "Make LoopSpec YAML from a recipe or blueprint. Adapt it, then call `notcodex_loop_verify`. Nothing is saved.",
      parameters: LoopyNewInput,
      success: LoopyNewResult,
    }),
    "Make a loop from a recipe",
  ),
  readOnly(
    Tool.make("notcodex_loop_infer", {
      ...shared,
      description:
        "Draft LoopSpec YAML from a JavaScript, TypeScript or shell script or a .loopy journal, without running it.",
      parameters: LoopyInferInput,
      success: LoopyInferResult,
    }),
    "Draft a loop from a script",
  ),
  readOnly(
    Tool.make("notcodex_loop_verify", {
      ...shared,
      description:
        "Check LoopSpec YAML and dry-run it with mocked steps. `ready` means it can run. This does not start the loop; the user starts it in Settings > Integrations.",
      parameters: LoopyVerifyInput,
      success: LoopyVerifyResult,
    }),
    "Check a loop",
  ),
);
