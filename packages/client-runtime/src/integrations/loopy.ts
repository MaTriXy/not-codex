import { LOOPY_WS_METHODS, type LoopyVerifyResult } from "@notcodex/contracts/integrations/loopy";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";

export function createLoopyEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    guide: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:loopy:guide",
      tag: LOOPY_WS_METHODS.guide,
      staleTimeMs: 60_000,
    }),
    newSpec: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:loopy:new",
      tag: LOOPY_WS_METHODS.new,
    }),
    infer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:loopy:infer",
      tag: LOOPY_WS_METHODS.infer,
    }),
    verify: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:loopy:verify",
      tag: LOOPY_WS_METHODS.verify,
    }),
    run: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:loopy:run",
      tag: LOOPY_WS_METHODS.run,
    }),
  };
}

/** The inputs of a loop as a person types them, or null when the text is not a JSON object. */
export function parseLoopInputs(text: string): Readonly<Record<string, unknown>> | null {
  if (text.trim() === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** One answer of the server about one exact text on one environment. */
export interface CheckedLoop {
  readonly environmentId: string;
  readonly yaml: string;
  readonly result: LoopyVerifyResult;
  /** Sent with the start, so that starting twice makes one run. */
  readonly requestId: string;
}

/** The check still applies: neither the text nor the environment changed after it. */
export function currentLoopCheck(
  checked: CheckedLoop | null,
  current: { readonly environmentId: string; readonly yaml: string },
): CheckedLoop | null {
  return checked !== null &&
    checked.yaml === current.yaml &&
    checked.environmentId === current.environmentId
    ? checked
    : null;
}
