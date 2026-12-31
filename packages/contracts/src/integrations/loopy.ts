import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { ProjectId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ModelSelection } from "../modelSelection.ts";
import { RuntimeMode } from "../providerPolicy.ts";
import { IntegrationRequestError } from "./base.ts";
import { IntegrationRequestId, IntegrationRunResult } from "./runs.ts";

export const LOOP_SPEC_MAX_LENGTH = 1_000_000;
const LoopSpecYaml = Schema.String.check(Schema.isMaxLength(LOOP_SPEC_MAX_LENGTH));

export const LoopyBlueprint = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
});

export const LoopyRecipe = Schema.Struct({
  name: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  scheduleMode: TrimmedNonEmptyString,
  cadence: Schema.NullOr(Schema.String),
  requiredInputs: Schema.Array(TrimmedNonEmptyString),
  minimumScore: Schema.Number,
  safety: TrimmedNonEmptyString,
});
export type LoopyRecipe = typeof LoopyRecipe.Type;

export const LoopyGuide = Schema.Struct({
  engineVersion: TrimmedNonEmptyString,
  guideUrl: TrimmedNonEmptyString,
  specGuide: TrimmedNonEmptyString,
  /** A small loop that verifies as it is. */
  starter: Schema.String,
  /** What this app allows a spec to do. */
  executionRules: TrimmedNonEmptyString,
  recipes: Schema.Array(LoopyRecipe),
  blueprints: Schema.Array(LoopyBlueprint),
});
export type LoopyGuide = typeof LoopyGuide.Type;

export const LoopyNewInput = Schema.Struct({
  id: TrimmedNonEmptyString.check(
    Schema.isMaxLength(100),
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
  ).annotate({ description: "The id of the new loop, such as nightly-review." }),
  from: Schema.Struct({
    kind: Schema.Literals(["recipe", "blueprint"]),
    name: TrimmedNonEmptyString,
  }).annotate({ description: "A recipe or blueprint name from notcodex_loop_guide." }),
});
export type LoopyNewInput = typeof LoopyNewInput.Type;

export const LoopyNewResult = Schema.Struct({ yaml: Schema.String });
export type LoopyNewResult = typeof LoopyNewResult.Type;

export const LoopyInferInput = Schema.Struct({
  source: LoopSpecYaml.annotate({ description: "The text of the script or journal." }),
  filename: TrimmedNonEmptyString.annotate({
    description: "Its file name. The extension selects the parser.",
  }),
});
export type LoopyInferInput = typeof LoopyInferInput.Type;

export const LoopyInferResult = Schema.Struct({
  kind: Schema.String,
  confidence: Schema.String,
  pattern: Schema.String,
  yaml: Schema.String,
  /** Names that look like secrets. The draft hides the values that the script gives them. */
  secretsFound: Schema.Array(Schema.String),
  notes: Schema.Array(Schema.String),
});
export type LoopyInferResult = typeof LoopyInferResult.Type;

export const LoopyDiagnostic = Schema.Struct({
  level: Schema.Literals(["error", "warning", "info"]),
  message: Schema.String,
  path: Schema.NullOr(Schema.String),
});
export type LoopyDiagnostic = typeof LoopyDiagnostic.Type;

export const LoopyVerifyInput = Schema.Struct({
  yaml: LoopSpecYaml.annotate({ description: "The complete LoopSpec YAML." }),
});
export type LoopyVerifyInput = typeof LoopyVerifyInput.Type;

export const LoopyVerifyResult = Schema.Struct({
  /** The spec has the right shape. */
  valid: Schema.Boolean,
  /** The spec also passed the dry run and the rules of this app, so it can run. */
  ready: Schema.Boolean,
  score: Schema.NullOr(Schema.Number),
  name: Schema.NullOr(Schema.String),
  engineVersion: TrimmedNonEmptyString,
  diagnostics: Schema.Array(LoopyDiagnostic),
});
export type LoopyVerifyResult = typeof LoopyVerifyResult.Type;

export const LOOPY_MAX_STEP_MINUTES = 240;

export const LoopyRunInput = Schema.Struct({
  requestId: IntegrationRequestId,
  projectId: ProjectId,
  yaml: LoopSpecYaml,
  inputs: Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  /** The longest time for one agent step. The spec itself limits the number of steps. */
  stepTimeoutMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: LOOPY_MAX_STEP_MINUTES }),
  ),
});
export type LoopyRunInput = typeof LoopyRunInput.Type;

export const LOOPY_WS_METHODS = {
  guide: "integrations.loopy.guide",
  new: "integrations.loopy.new",
  infer: "integrations.loopy.infer",
  verify: "integrations.loopy.verify",
  run: "integrations.loopy.run",
} as const;

const error = Schema.Union([IntegrationRequestError, EnvironmentAuthorizationError]);

export const LoopyRpcGroup = RpcGroup.make(
  Rpc.make(LOOPY_WS_METHODS.guide, { payload: Schema.Struct({}), success: LoopyGuide, error }),
  Rpc.make(LOOPY_WS_METHODS.new, { payload: LoopyNewInput, success: LoopyNewResult, error }),
  Rpc.make(LOOPY_WS_METHODS.infer, { payload: LoopyInferInput, success: LoopyInferResult, error }),
  Rpc.make(LOOPY_WS_METHODS.verify, {
    payload: LoopyVerifyInput,
    success: LoopyVerifyResult,
    error,
  }),
  Rpc.make(LOOPY_WS_METHODS.run, { payload: LoopyRunInput, success: IntegrationRunResult, error }),
);

/** Requests a client polls or caches. */
export const LOOPY_QUERY_SCOPES = {
  [LOOPY_WS_METHODS.guide]: AuthOrchestrationReadScope,
} as const;

/** Requests a person starts. The client checks these before it sends them. */
export const LOOPY_COMMAND_SCOPES = {
  [LOOPY_WS_METHODS.new]: AuthOrchestrationReadScope,
  [LOOPY_WS_METHODS.infer]: AuthOrchestrationReadScope,
  [LOOPY_WS_METHODS.verify]: AuthOrchestrationReadScope,
  [LOOPY_WS_METHODS.run]: AuthOrchestrationOperateScope,
} as const;
