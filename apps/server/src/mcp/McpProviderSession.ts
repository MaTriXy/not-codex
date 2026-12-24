import type { CommandRelay } from "./CommandRelay.ts";
import type { ManagedMcpServers } from "./ManagedMcpServers.ts";
import type { ProjectId, EnvironmentId, ProviderInstanceId, ThreadId } from "@notcodex/contracts";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import {
  McpInvocationContext,
  type McpCapability,
  type McpInvocationScope,
} from "./McpInvocationContext.ts";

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
  readonly projectId?: ProjectId | undefined;
  readonly relay?: CommandRelay;
  readonly servers?: ManagedMcpServers;
  readonly disabledSkills?: readonly string[];
  readonly toolsChanged?: Effect.Effect<boolean>;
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
  handoff?: Deferred.Deferred<void>;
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

function currentBinding(scope: McpInvocationScope) {
  const binding = sessionsByThread.get(scope.threadId);
  if (
    !binding ||
    binding.config.environmentId !== scope.environmentId ||
    binding.config.providerSessionId !== scope.providerSessionId ||
    binding.config.providerInstanceId !== scope.providerInstanceId
  )
    return undefined;
  return binding;
}
export function isCurrentMcpSession(scope: McpInvocationScope) {
  return currentBinding(scope) !== undefined;
}
export function currentSessionAccess(capability: McpCapability) {
  const canAccess = (scope: McpInvocationScope) =>
    scope.capabilities.has(capability) && isCurrentMcpSession(scope);
  const enabled = () => {
    const fiber = Fiber.getCurrent();
    const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
    return !!scope && canAccess(scope);
  };
  return { canAccess, enabled };
}
export function backgroundWaitFor(scope: McpInvocationScope): BackgroundWait | undefined {
  return currentBinding(scope)?.wait;
}

// Do not return a tool result to the outgoing process while it can still
// ask the model for more work. Wait outside the orchestration command queue.
export const awaitWorktreeDetach =
  (scope: McpInvocationScope) =>
  <A, E, R>(commit: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const binding = currentBinding(scope);
      if (!binding) return commit;
      const detached = Deferred.makeUnsafe<void>();
      binding.handoff = detached;
      return commit.pipe(
        Effect.tap(() => Deferred.await(detached).pipe(Effect.timeoutOption("3 seconds"))),
        Effect.ensuring(
          Effect.sync(() => {
            if (binding.handoff === detached) delete binding.handoff;
          }),
        ),
      );
    });

export function handingOffWorktree(config: McpProviderSessionConfig) {
  const binding = sessionsByThread.get(config.threadId);
  return binding?.config === config && binding.handoff !== undefined;
}

export function setMcpProviderSession(config: McpProviderSessionConfig): void {
  clearMcpProviderSession(config.threadId);
  sessionsByThread.set(config.threadId, { config });
}

export function readMcpProviderSession(threadId: ThreadId): McpProviderSessionConfig | undefined {
  return sessionsByThread.get(threadId)?.config;
}

export function relayFor(scope: McpInvocationScope) {
  return currentBinding(scope)?.config.relay;
}

export const refreshCommandRoutes = Effect.suspend(() =>
  Effect.forEach(
    [...sessionsByThread.values()].flatMap(({ config }) =>
      config.relay?.active ? [config.relay] : [],
    ),
    (relay) => relay.refresh,
    { discard: true, concurrency: 4 },
  ),
);

export function prepareAgentTools(
  session: McpProviderSessionConfig,
  cwd: string,
  environment: NodeJS.ProcessEnv,
) {
  return session.relay
    ? session.relay
        .prepare(session, cwd, environment)
        .pipe(Effect.map((servers): McpProviderSessionConfig => ({ ...session, servers })))
    : Effect.succeed(session);
}

export function clearMcpProviderSession(threadId: ThreadId): void {
  sessionsByThread.get(threadId)?.config.relay?.close();
  const pending = sessionsByThread.get(threadId)?.handoff;
  if (pending) Deferred.doneUnsafe(pending, Exit.void);
  sessionsByThread.delete(threadId);
}

export function clearAllMcpProviderSessions(): void {
  for (const threadId of sessionsByThread.keys()) clearMcpProviderSession(threadId);
}
