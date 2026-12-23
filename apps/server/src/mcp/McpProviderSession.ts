import type { EnvironmentId, ProviderInstanceId, ThreadId } from "@notcodex/contracts";

import type * as Effect from "effect/Effect";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

export interface BackgroundWaitRequest {
  readonly taskIds: readonly string[];
  readonly waiting?: boolean | undefined;
  readonly needsUserAction?: boolean | undefined;
}

type BackgroundWait = (request: BackgroundWaitRequest) => Effect.Effect<
  {
    readonly matched: readonly string[];
    readonly unmatched: readonly string[];
  },
  string
>;

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
}

interface ProviderBinding {
  readonly config: McpProviderSessionConfig;
  wait?: BackgroundWait;
}

const sessionsByThread = new Map<ThreadId, ProviderBinding>();

// Bind to the credential that launched the process. A replacement in the
// same thread cannot inherit a callback or accept an earlier credential.
export function bindBackgroundWait(config: McpProviderSessionConfig, wait: BackgroundWait) {
  const binding = sessionsByThread.get(config.threadId);
  if (binding?.config === config) binding.wait = wait;
  return () => {
    if (binding?.wait === wait) delete binding.wait;
  };
}

export function backgroundWaitFor(scope: McpInvocationScope): BackgroundWait | undefined {
  const binding = sessionsByThread.get(scope.threadId);
  if (
    !binding ||
    binding.config.environmentId !== scope.environmentId ||
    binding.config.providerSessionId !== scope.providerSessionId ||
    binding.config.providerInstanceId !== scope.providerInstanceId
  )
    return undefined;
  return binding.wait;
}

export function setMcpProviderSession(config: McpProviderSessionConfig): void {
  sessionsByThread.set(config.threadId, { config });
}

export function readMcpProviderSession(threadId: ThreadId): McpProviderSessionConfig | undefined {
  return sessionsByThread.get(threadId)?.config;
}

export function clearMcpProviderSession(threadId: ThreadId): void {
  sessionsByThread.delete(threadId);
}

export function clearAllMcpProviderSessions(): void {
  sessionsByThread.clear();
}
