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
