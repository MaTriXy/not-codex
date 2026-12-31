// The bridge to the Monkey D. Loopy runtime, which works with promises and keeps its own journal.
import type { LoopSpec } from "@loopyc/core";
import { createRuntime, Journal, type LoopCtx, type RunResult } from "@loopyc/runtime";
import { interpretLoop } from "@loopyc/verify";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";

import { LOOPY_HARNESS } from "./authoringWorker.ts";

export class LoopyEngineError extends Schema.TaggedError<LoopyEngineError>()("LoopyEngineError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "The loop engine stopped with an error.";
  }
}

export interface AgentStep {
  /** The same for the same step of the same run, also after a restart. */
  readonly key: string;
  /** Its place in the run, such as `2.1` for the first step of the second round. */
  readonly place: string;
  readonly prompt: string;
}

export type LoopyOutcome =
  | { readonly type: "completed"; readonly state: Record<string, unknown> }
  | { readonly type: "failed"; readonly reason: string }
  | { readonly type: "sleeping"; readonly wakeAt: number }
  | { readonly type: "needs-approval"; readonly ask: string };

interface EngineOptions<E extends Error, R> {
  readonly directory: string;
  readonly runId: string;
  readonly spec: LoopSpec;
  readonly inputs: Record<string, unknown>;
  /** A person approved what the run waits for. This approves one breakpoint or one cap, not more. */
  readonly approved: boolean;
  readonly runAgent: (
    step: AgentStep,
  ) => Effect.Effect<{ readonly reply: string; readonly tokens: number | null }, E, R>;
}

const notAllowed = async () => {
  throw new Error("Shell and HTTP effects are not allowed.");
};

const outcomeOf = (result: RunResult, ask: string | undefined): LoopyOutcome => {
  const reason = result.reason ?? "The loop ended without a reason.";
  switch (result.status) {
    case "completed":
      return { type: "completed", state: result.state };
    case "waiting":
      return { type: "sleeping", wakeAt: result.wakeAt ?? 0 };
    case "paused":
      return { type: "needs-approval", ask: ask ?? reason };
    case "stopped":
    case "failed":
    case "uncertain":
      return { type: "failed", reason };
  }
};

/**
 * Runs the loop until it ends, sleeps or needs a person. The journal in `directory` holds every
 * finished step, so calling this again continues where the last call ended.
 *
 * When the server stops inside a step, the journal keeps that step open. The next call takes the
 * same step again, with the same key, so that `runAgent` finds the agent that already works on it.
 */
export const advance = Effect.fn("loopy.advance")(function* <E extends Error, R>(
  options: EngineOptions<E, R>,
) {
  const { directory, runId, spec } = options;
  const fork = yield* FiberSet.makeRuntime<R, { reply: string; tokens: number | null }, E>();
  const events = () => new Journal(directory, runId).load();

  let lastStep = "";
  let tries = 0;
  const harness = async ({ prompt }: { readonly prompt: string }) => {
    // The engine writes a step to its journal before it calls this. A second call for the same step
    // is a retry that the spec asked for, and starts a new agent.
    const open = events().findLast((event) => event.type === "effect")?.data;
    const [round, seq] = [Number(open?.["iteration"]), Number(open?.["seq"])];
    const step = `${runId}-${round}-${seq}`;
    tries = step === lastStep ? tries + 1 : 0;
    lastStep = step;
    const fiber = fork(
      options.runAgent({ key: `${step}-${tries}`, place: `${round + 1}.${seq + 1}`, prompt }),
    );
    const exit = await new Promise<Exit.Exit<{ reply: string; tokens: number | null }, E>>(
      (resolve) => void fiber.addObserver(resolve),
    );
    if (Exit.isSuccess(exit)) {
      const { reply, tokens } = exit.value;
      return { result: reply, ...(tokens === null ? {} : { usage: { tokens } }) };
    }
    // The run was cancelled or the server stops. Any answer would end this step in the journal.
    if (Cause.hasInterruptsOnly(exit.cause)) return new Promise<never>(() => {});
    throw Cause.squash(exit.cause);
  };

  const engineFailed = (cause: unknown) => new LoopyEngineError({ cause });
  const capOpen = yield* Effect.try({
    try: () =>
      events().findLast(({ type }) => type === "cap" || type === "cap_cleared")?.type === "cap",
    catch: engineFailed,
  });
  let approvals = options.approved && !capOpen ? 1 : 0;
  let ask: string | undefined;
  const config = interpretLoop(spec);
  const iterate = async (ctx: LoopCtx) => {
    const answered = events().filter(
      ({ type, data }) =>
        type === "effect" && data["kind"] === "breakpoint" && data["iteration"] === ctx.iteration,
    ).length;
    let asked = 0;
    const breakpoint = ctx.breakpoint;
    ctx.breakpoint = (question) => {
      ask = question.ask;
      asked += 1;
      if (asked <= answered || approvals === 0) return breakpoint(question);
      approvals -= 1;
      return breakpoint({ ...question, autoApproveIn: [LOOPY_HARNESS] });
    };
    await config.iterate(ctx);
  };

  const runtime = createRuntime(
    { ...config, iterate },
    {
      cwd: directory,
      runId,
      inputs: options.inputs,
      mode: LOOPY_HARNESS,
      env: {},
      effectEnv: {},
      autoApprove: false,
      approveCaps: options.approved,
      maxBlockMs: 0,
      agentHarnesses: { [LOOPY_HARNESS]: harness },
      effects: { shell: notAllowed, http: notAllowed },
    },
  );
  const result = yield* Effect.tryPromise({
    try: async () => {
      const first = await runtime.run();
      // Only agent steps are allowed, and `runAgent` never starts the same step twice.
      return first.status === "uncertain"
        ? runtime.recoverUncertain({
            action: "retry",
            actor: LOOPY_HARNESS,
            reason: "The server stopped during this step.",
          })
        : first;
    },
    catch: engineFailed,
  });
  return outcomeOf(result, ask);
}, Effect.scoped);
