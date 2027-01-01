// What a person or an agent starts from when they write a Monkey D. Loopy spec.
import {
  BUILTIN_RECIPE_CATALOG,
  getBlueprint,
  instantiateRecipe,
  listBlueprints,
  LOOPSPEC_GUIDE,
} from "@loopyc/core";
import { IntegrationRequestError } from "@notcodex/contracts/integrations/base";
import type { LoopyGuide, LoopyNewInput } from "@notcodex/contracts/integrations/loopy";
import * as Effect from "effect/Effect";

import { LOOPY_ENGINE_VERSION, LOOPY_HARNESS, useOwnHarness } from "./authoringWorker.ts";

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
  budget: { wallclock: 2h }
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
    // Loopy's types are written for zod 3, so this list has no type under zod 4.
    requiredInputs: (manifest.inputs as ReadonlyArray<{ name: string; required: boolean }>)
      .filter((input) => input.required)
      .map((input) => input.name),
    minimumScore: manifest.minimum_score,
    safety: manifest.safety.rationale,
  })),
  blueprints: listBlueprints().map(({ name, description }) => ({ name, description })),
};

const engineFailed = (reason: string) => (cause: unknown) =>
  new IntegrationRequestError({ code: "execution-failed", reason, cause });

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
