// Writes and checks Monkey D. Loopy specs. Nothing here runs a command, an agent or a request.
import {
  BUILTIN_RECIPE_CATALOG,
  FACTORY_VERSION,
  getBlueprint,
  instantiateRecipe,
  listBlueprints,
  loadSpecFromYaml,
  LOOPSPEC_GUIDE,
  type LoopSpec,
  type Step,
} from "@loopyc/core";
import { scoreLoop, verifyLoop } from "@loopyc/verify";
import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type {
  LoopyDiagnostic,
  LoopyGuide,
  LoopyInferInput,
  LoopyNewInput,
  LoopyVerifyResult,
} from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";

export const LOOPY_ENGINE_VERSION = FACTORY_VERSION;
/** The only agent harness a spec can name here. */
export const LOOPY_HARNESS = "not-codex";

const EXECUTION_RULES = `This app runs a LoopSpec only when it verifies. Every agent step must use \`harness: ${LOOPY_HARNESS}\`, which starts an ordinary thread. Steps, exit actions and hooks of kind shell or http are not allowed: ask an agent step to do that work. A breakpoint or a cap with \`on_cap_exceeded: breakpoint\` waits until a person resumes the run. This app does not start loops on a schedule.`;

/** A small loop that verifies as it is: one agent step, then the end. */
const STARTER = `loopspec: "0.1"
id: not-codex-review
meta:
  name: Not Codex review loop
pattern: react
state:
  store: journal
  vars:
    agent_runs: { type: int, init: 0 }
body:
  - id: review
    kind: agent
    harness: not-codex
    prompt: Review the current work and complete one safe, verifiable improvement.
    on_done: { incr: agent_runs }
terminate:
  signal: state-predicate
  until: "\${state.agent_runs >= 1}"
caps:
  max_iterations: 2
  on_cap_exceeded: fail
schedule: { mode: manual }
`;

export const guide: LoopyGuide = {
  engineVersion: LOOPY_ENGINE_VERSION,
  guideUrl: "https://matrixy.github.io/Monkey.D.Loopy/agent-guide",
  specGuide: LOOPSPEC_GUIDE,
  starter: STARTER,
  executionRules: EXECUTION_RULES,
  recipes: BUILTIN_RECIPE_CATALOG.list().map(({ manifest }) => ({
    name: manifest.name,
    title: manifest.title,
    summary: manifest.summary,
    scheduleMode: manifest.schedule.mode,
    cadence: manifest.schedule.cadence ?? null,
    requiredInputs: manifest.inputs.filter((input) => input.required).map((input) => input.name),
    minimumScore: manifest.minimum_score,
    safety: manifest.safety.rationale,
  })),
  blueprints: listBlueprints().map(({ name, description }) => ({ name, description })),
};

const engineFailed = (reason: string) => (cause: unknown) =>
  new IntegrationRequestError({ code: "execution-failed", reason, cause });

/** The engine's own recipes name command line agents. Here every agent step is a thread. */
const useOwnHarness = (yaml: string) =>
  yaml.replace(/(\bharness:\s*)[\w-]+/g, `$1${LOOPY_HARNESS}`);

export const newSpec = Effect.fn("loopy.newSpec")(function* ({ id, from }: LoopyNewInput) {
  const yaml = yield* Effect.try({
    try: () => {
      if (from.kind === "recipe") {
        const recipe = BUILTIN_RECIPE_CATALOG.get(from.name);
        return recipe && instantiateRecipe(recipe, id);
      }
      return getBlueprint(from.name)?.yaml.replace(/^id:.*$/m, `id: ${id}`);
    },
    catch: engineFailed(`Could not make a loop from ${from.kind} "${from.name}".`),
  });
  if (yaml === undefined) {
    return yield* new IntegrationRequestError({
      code: "not-found",
      reason: `There is no ${from.kind} named "${from.name}".`,
    });
  }
  return { yaml: useOwnHarness(yaml) };
});

/** Hides `API_KEY=value` and bearer tokens that a script holds. A reference such as `$KEY` stays. */
const hideSecrets = (text: string) =>
  text
    .replace(/\bBearer +(?!\$)[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b(\w*(?:api_?key|token|secret|password)\w*)=(\\?["']?)(?!\$)[^\s"'\\;&|]+/gi,
      "$1=$2[REDACTED]",
    );

export const infer = Effect.fn("loopy.infer")(function* ({ filename, source }: LoopyInferInput) {
  // This package brings the TypeScript compiler, so it loads only when it is used.
  const { inferScaffold } = yield* Effect.tryPromise({
    try: () => import("@loopyc/infer"),
    catch: engineFailed("Could not load the script reader."),
  });
  const { kind, factpack, draftYaml } = yield* Effect.try({
    try: () => inferScaffold(filename, source),
    catch: engineFailed(`Could not read ${filename} as a loop.`),
  });
  return {
    kind,
    confidence: factpack.confidence,
    pattern: factpack.candidatePattern,
    yaml: useOwnHarness(hideSecrets(draftYaml)),
    secretsFound: factpack.secretsFlagged,
    notes: factpack.notes,
  };
});

const notAllowed = (message: string): LoopyDiagnostic => ({ level: "error", message, path: null });

/** What the spec asks for that this app does not run. */
function policyDiagnostics(spec: LoopSpec): ReadonlyArray<LoopyDiagnostic> {
  const harnesses = new Set<string>();
  const effects = new Set<string>();
  const visit = (steps: ReadonlyArray<Step>) => {
    for (const step of steps) {
      if (step.kind === "agent") harnesses.add(step.harness);
      if (step.kind === "shell" || step.kind === "http") effects.add(`step "${step.id}"`);
      if (step.kind === "reduce") visit(step.body);
    }
  };
  visit(spec.body);
  const exit = spec.terminate.on_exit;
  if (exit?.kind === "agent") harnesses.add(exit.harness ?? "");
  else if (exit !== undefined) effects.add("terminate.on_exit");
  if (spec.observe?.hooks?.completed !== undefined) effects.add("observe.hooks.completed");
  harnesses.delete(LOOPY_HARNESS);
  return [
    ...[...harnesses].map((harness) =>
      notAllowed(`Agent harness "${harness}" is not allowed. Use "${LOOPY_HARNESS}".`),
    ),
    ...[...effects].map((where) =>
      notAllowed(
        `The shell or HTTP action in ${where} is not allowed. Use an agent step with harness "${LOOPY_HARNESS}".`,
      ),
    ),
  ];
}

/** Parses the spec, applies the rules of this app and dry-runs it with mocked effects. */
export const check = Effect.fn("loopy.check")(function* (yaml: string) {
  const parsed = yield* Effect.try({
    try: () => loadSpecFromYaml(yaml),
    catch: engineFailed("Could not read the loop."),
  });
  const { spec } = parsed;
  const diagnostics: Array<LoopyDiagnostic> = [
    ...(parsed.parseErrors ?? []).map(notAllowed),
    ...(parsed.validation?.diagnostics ?? []).map(({ severity, message, path }) => ({
      level: severity,
      message,
      path: path ?? null,
    })),
  ];
  const result = (
    outcome: Pick<LoopyVerifyResult, "valid" | "ready" | "score">,
  ): { readonly spec: LoopSpec | null; readonly result: LoopyVerifyResult } => ({
    spec: outcome.ready && spec !== undefined ? spec : null,
    result: {
      ...outcome,
      name: spec?.meta?.name ?? spec?.id ?? null,
      engineVersion: LOOPY_ENGINE_VERSION,
      diagnostics,
    },
  });
  const blocked = () => diagnostics.some(({ level }) => level === "error");
  if (spec === undefined || blocked()) return result({ valid: false, ready: false, score: null });
  diagnostics.push(...policyDiagnostics(spec));
  if (blocked()) return result({ valid: true, ready: false, score: null });

  const report = yield* Effect.tryPromise({
    try: () => verifyLoop(spec, parsed.capsInjected ?? false),
    catch: engineFailed("Could not verify the loop."),
  });
  diagnostics.push(
    ...report.issues.map(({ severity, message }) => ({ level: severity, message, path: null })),
  );
  if (!report.ok && report.reason !== undefined && !blocked()) {
    diagnostics.push(notAllowed(report.reason));
  }
  return result({ valid: true, ready: report.ok, score: scoreLoop(spec, report).total });
});
