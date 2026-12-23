import {
  ORCHESTRATION_WS_METHODS,
  type ThreadId,
  type ThreadWorkspaceStatus,
  WS_METHODS,
} from "@notcodex/contracts";
import { Atom } from "effect/unstable/reactivity";

import { isMissingWorkspaceError } from "@notcodex/shared/path";
import { request } from "../rpc/client.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export function createFilesystemEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    // Keep failures for different sessions out of each other's query cache.
    workspaceRecovery: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:filesystem:workspace-recovery",
      staleTimeMs: 0,
      execute: ({ threadId }: { threadId: ThreadId; failedAt: string; path: string }) =>
        request(ORCHESTRATION_WS_METHODS.getWorkspaceStatus, { threadId }),
    }),
    browse: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:filesystem:browse",
      tag: WS_METHODS.filesystemBrowse,
    }),
  };
}

export function workspaceRecoveryInput(
  thread: {
    readonly id: ThreadId;
    readonly worktreePath: string | null;
    readonly session: { readonly lastError: string | null; readonly updatedAt: string } | null;
  } | null,
  projectRoot: string | null | undefined,
  enabled: boolean | undefined,
) {
  if (!enabled || !thread?.session) return null;
  const path = thread.worktreePath ?? projectRoot;
  if (!path || !isMissingWorkspaceError(thread.session.lastError, path)) return null;
  return { threadId: thread.id, path, failedAt: thread.session.updatedAt };
}

export function workspaceRecoveryState(
  input: ReturnType<typeof workspaceRecoveryInput>,
  query: {
    readonly data: ThreadWorkspaceStatus | null;
    readonly error: string | null;
    readonly isPending: boolean;
  },
) {
  // A disconnected client or a failed stat cannot establish that a path is
  // missing. Allow another attempt and keep the original provider error.
  if (!input || query.error !== null) return null;
  const result = query.data;
  if (!result) return query.isPending ? "checking" : null;
  if (result.path !== input.path || result.status === "unknown") return null;
  return result.status;
}

export function workspaceRecoveryTitle(status: "checking" | "missing" | "not-directory") {
  switch (status) {
    case "checking":
      return "Checking workspace folder…";
    case "not-directory":
      return "Workspace path is not a folder";
    case "missing":
      return "Workspace folder missing";
  }
}
