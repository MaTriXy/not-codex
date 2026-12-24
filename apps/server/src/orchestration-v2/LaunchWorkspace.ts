import { CommandId, EventId, type ThreadId } from "@notcodex/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import {
  ProjectSetupScriptRunner,
  type ProjectSetupScriptRunnerInput,
} from "../project/ProjectSetupScriptRunner.ts";

/** Preserve the setup runner's broader pre-refactor message normalization. */
function legacySetupFailureDescription(cause: unknown): string {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof cause.message === "string"
  ) {
    return cause.message;
  }
  return String(cause);
}

// A directory deleted outside Git leaves an admin entry that prevents
// checking out its branch again. Keep the original branch and destination.
export const restoreWorktree = Effect.fn("LaunchWorkspace.restoreWorktree")(function* (
  git: GitWorkflowService["Service"],
  cwd: string,
  branch: string,
  path: string,
) {
  yield* git.pruneWorktrees({ cwd, path, branch });
  return yield* git.createWorktree({ cwd, refName: branch, path });
});

// Both the synchronous bootstrap and the durable launch use the same Git
// policy and the same setup terminal and activity records.
export const makeLaunchWorkspace = Effect.gen(function* () {
  const git = yield* GitWorkflowService;
  const setup = yield* ProjectSetupScriptRunner;
  const engine = yield* OrchestrationEngineService;
  const crypto = yield* Crypto.Crypto;

  const createWorktree = Effect.fn("LaunchWorkspace.createWorktree")(function* (input: {
    cwd: string;
    baseRef: string;
    branch: string | undefined;
    startFromOrigin: boolean | undefined;
    path: string | null;
  }) {
    const { cwd, baseRef } = input;
    let refName = baseRef;
    let startedFromOrigin = false;
    // The origin preference also applies to projects without a remote.
    if (input.startFromOrigin && (yield* git.remoteExists({ cwd, remoteName: "origin" }))) {
      startedFromOrigin = true;
      yield* git.fetchRemote({ cwd, remoteName: "origin" });
      refName = (yield* git.resolveRemoteTrackingCommit({
        cwd,
        refName: baseRef,
        fallbackRemoteName: "origin",
      })).commitSha;
    }
    const result = yield* git.createWorktree({
      cwd,
      refName,
      newRefName: input.branch,
      baseRefName: baseRef,
      path: input.path,
    });
    return { ...result, startedFromOrigin };
  });

  const startSetup = Effect.fn("LaunchWorkspace.startSetup")(function* (
    input: ProjectSetupScriptRunnerInput & { threadId: ThreadId },
  ) {
    const { threadId, worktreePath } = input;
    const requestedAt = DateTime.formatIso(yield* DateTime.now);
    // Activities with equal timestamps are sorted by ID, including after reload.
    const launchId = yield* crypto.randomUUIDv4;
    const record = Effect.fnUntraced(
      function* (
        kind: "setup-script.requested" | "setup-script.started" | "setup-script.failed",
        summary: string,
        payload: Record<string, unknown>,
        createdAt: string,
      ) {
        yield* engine.dispatch({
          type: "thread.activity.append",
          threadId,
          createdAt,
          commandId: CommandId.make(`server:setup-script-activity:${yield* crypto.randomUUIDv4}`),
          activity: {
            id: EventId.make(`${launchId}-${kind}`),
            createdAt,
            turnId: null,
            kind,
            summary,
            tone: kind === "setup-script.failed" ? "error" : "info",
            payload: { ...payload, worktreePath },
          },
        });
      },
      (effect) => effect.pipe(Effect.ignoreCause({ log: true })),
    );
    // Not Codex treats setup script launch failures as nonfatal.
    const result = yield* setup.runForThread(input).pipe(Effect.result);
    if (result._tag === "Failure") {
      const error = result.failure;
      const detail =
        error._tag === "ProjectSetupScriptOperationError"
          ? legacySetupFailureDescription(error.cause)
          : "Project was not found for setup script execution.";
      yield* record("setup-script.failed", "Setup script failed to start", { detail }, requestedAt);
      yield* Effect.logWarning("bootstrap turn start failed to launch setup script", {
        threadId,
        worktreePath,
        detail,
      });
      return { status: "failed" as const, detail };
    }
    if (result.success.status !== "started") return result.success;
    const { scriptId, scriptName, terminalId } = result.success;
    const payload = { scriptId, scriptName, terminalId };
    yield* record("setup-script.requested", "Starting setup script", payload, requestedAt);
    yield* record(
      "setup-script.started",
      "Setup script started",
      payload,
      DateTime.formatIso(yield* DateTime.now),
    );
    return { status: "started" as const, scriptName, terminalId };
  });
  return { createWorktree, startSetup };
});
