// Checks a loop and drafts one from a script, in a process of its own. The dry run of the engine and
// the script reader never yield, so on the server's thread a long loop would stop every client.
// Keep this module free of Effect: the process starts for each check.
import { FACTORY_VERSION, loadSpecFromYaml, type LoopSpec, type Step } from "@loopyc/core";
import { scoreLoop, verifyLoop } from "@loopyc/verify";
import type {
  LoopyDiagnostic,
  LoopyInferInput,
  LoopyInferResult,
  LoopyVerifyInput,
  LoopyVerifyResult,
} from "@notcodex/contracts/integrations/loopy";

export const LOOPY_ENGINE_VERSION = FACTORY_VERSION;
/** The only agent harness a spec can name here. */
export const LOOPY_HARNESS = "not-codex";

/** The dry run reads its journal again for each round, so its time grows with the square of this. */
const MAX_DRY_ROUNDS = 100;

export type LoopyAuthoringRequest =
  | ({ readonly type: "check" } & LoopyVerifyInput)
  | ({ readonly type: "infer" } & LoopyInferInput);

/** The engine's own recipes name command line agents. Here every agent step is a thread. */
export const useOwnHarness = (yaml: string) =>
  yaml.replace(/(\bharness:\s*)[\w-]+/g, `$1${LOOPY_HARNESS}`);

/** Hides `API_KEY=value` and bearer tokens that a script holds. A reference such as `$KEY` stays. */
const hideSecrets = (text: string) =>
  text
    .replace(/\bBearer +(?!\$)[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b(\w*(?:api_?key|token|secret|password)\w*)=(\\?["']?)(?!\$)[^\s"'\\;&|]+/gi,
      "$1=$2[REDACTED]",
    );

async function inferLoop({ filename, source }: LoopyInferInput): Promise<LoopyInferResult> {
  // This package brings the TypeScript compiler, so it loads only when it is used.
  const { inferScaffold } = await import("@loopyc/infer");
  const { kind, factpack, draftYaml } = inferScaffold(filename, source);
  return {
    kind,
    confidence: factpack.confidence,
    pattern: factpack.candidatePattern,
    yaml: useOwnHarness(hideSecrets(draftYaml)),
    secretsFound: factpack.secretsFlagged,
    notes: factpack.notes,
  };
}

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
async function checkLoop({ yaml }: LoopyVerifyInput): Promise<LoopyVerifyResult> {
  const parsed = loadSpecFromYaml(yaml);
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
  ): LoopyVerifyResult => ({
    ...outcome,
    name: spec?.meta?.name ?? spec?.id ?? null,
    engineVersion: LOOPY_ENGINE_VERSION,
    diagnostics,
  });
  const blocked = () => diagnostics.some(({ level }) => level === "error");
  if (spec === undefined || blocked()) return result({ valid: false, ready: false, score: null });
  diagnostics.push(...policyDiagnostics(spec));
  if (blocked()) return result({ valid: true, ready: false, score: null });

  const rounds = spec.caps.max_iterations;
  const report = await verifyLoop(
    { ...spec, caps: { ...spec.caps, max_iterations: Math.min(rounds, MAX_DRY_ROUNDS) } },
    parsed.capsInjected ?? false,
  );
  diagnostics.push(
    ...report.issues.map(({ severity, message }) => ({ level: severity, message, path: null })),
  );
  if (rounds > MAX_DRY_ROUNDS) {
    diagnostics.push({
      level: "info",
      message: `The dry run did at most ${MAX_DRY_ROUNDS} rounds. The loop can do ${rounds}.`,
      path: null,
    });
  }
  if (!report.ok && report.reason !== undefined && !blocked()) {
    diagnostics.push(notAllowed(report.reason));
  }
  return result({ valid: true, ready: report.ok, score: scoreLoop(spec, report).total });
}

/** Reads one request from standard input and writes its answer. */
export async function runLoopyAuthoringWorker() {
  const { text } = await import("node:stream/consumers");
  const request = JSON.parse(await text(process.stdin)) as LoopyAuthoringRequest;
  const answer = await (request.type === "check" ? checkLoop(request) : inferLoop(request));
  process.stdout.write(JSON.stringify(answer));
}
