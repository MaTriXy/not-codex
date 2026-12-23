import {
  type ProviderApprovalDecision,
  type ProviderDriverKind,
  type ThreadId,
} from "@notcodex/contracts";
import * as Schema from "effect/Schema";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  type ProviderAdapterError,
} from "../Errors.ts";
const isAcpProcessExitedError = Schema.is(EffectAcpErrors.AcpProcessExitedError);
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

const sessionOpenMethods = new Set([
  "session/new",
  "session/load",
  "session/resume",
  "session/fork",
]);

function isMcpStartupFailure(error: EffectAcpErrors.AcpRequestError, method: string) {
  if (error.code !== -32603 || !sessionOpenMethods.has(error.method ?? method)) return false;
  const data = error.data;
  if (!data || typeof data !== "object" || !("details" in data)) return false;
  return typeof data.details === "string" && /^MCP .+ initialize failed:/u.test(data.details);
}

// Cursor and Grok can report sandbox startup failures during session open
// or lazily on the first command. ACP sometimes wraps the original cause.
function unsupportedCommandSandbox(error: EffectAcpErrors.AcpRequestError) {
  const seen = new Set<object>();
  const unsupported = (value: unknown) =>
    typeof value === "string" && value.includes("sandboxing is not supported");
  if (
    error.data &&
    typeof error.data === "object" &&
    "details" in error.data &&
    unsupported(error.data.details)
  )
    return true;
  let current: unknown = error;
  while (current instanceof Error && !seen.has(current)) {
    if (unsupported(current.message)) return true;
    seen.add(current);
    current = current.cause;
  }
  return false;
}

export function mapAcpToAdapterError(
  provider: ProviderDriverKind,
  threadId: ThreadId,
  method: string,
  error: EffectAcpErrors.AcpError,
): ProviderAdapterError {
  if (isAcpProcessExitedError(error)) {
    return new ProviderAdapterSessionClosedError({
      provider,
      threadId,
      cause: error,
    });
  }
  // The native diagnostic can include server names and private configuration.
  // Do not attach it as a nested cause on an error that can reach a client.
  if (isAcpRequestError(error) && isMcpStartupFailure(error, method)) {
    return new ProviderAdapterRequestError({
      provider,
      method,
      detail:
        "The agent could not initialize an MCP server. Check the agent's MCP server settings and reconnect.",
    });
  }
  if (
    (provider === "cursor" || provider === "grok") &&
    isAcpRequestError(error) &&
    unsupportedCommandSandbox(error)
  ) {
    return new ProviderAdapterRequestError({
      provider,
      method,
      detail:
        "The agent could not start its command sandbox. Check that the provider CLI supports sandboxing on this host and that your system policy allows its sandbox helper, then reconnect.",
    });
  }
  return new ProviderAdapterRequestError({
    provider,
    method,
    detail: error.message,
    cause: error,
  });
}

export function acpPermissionOutcome(decision: ProviderApprovalDecision): string {
  switch (decision) {
    case "acceptForSession":
      return "allow-always";
    case "accept":
      return "allow-once";
    case "decline":
    default:
      return "reject-once";
  }
}
