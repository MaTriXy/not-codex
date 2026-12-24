import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  type OrchestrationCommand,
} from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { currentSessionAccess } from "../mcp/McpProviderSession.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import { canCloseThread, closeState, type PendingThreadClose } from "./PendingThreadClose.ts";
import { makeProviderCaller, type ProviderCaller } from "./WorktreeHandoff.ts";

export const organizationAccess = currentSessionAccess("threadOrganization");
export const OrganizeInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: Schema.optionalKey(ThreadId),
  action: Schema.Literals(["settle", "archive", "unsettle", "pin", "unpin", "snooze", "unsnooze"]),
  snoozedUntil: Schema.optionalKey(IsoDateTime),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const OrganizeResult = Schema.Union([
  Schema.Struct({ sequence: Schema.Number }),
  Schema.Struct({ settlesWhenTurnEnds: Schema.Literal(true) }),
  Schema.Struct({ archivesWhenTurnEnds: Schema.Literal(true) }),
]);

const expiry = 24 * 60 * 60 * 1000;
export const makeThreadOrganization = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const engine = yield* OrchestrationEngineService;
  const query = yield* ProjectionSnapshotQuery;
  const caller = yield* makeProviderCaller;
  const crypto = yield* Crypto.Crypto;
  const terminals = yield* Effect.serviceOption(TerminalManager);
  const pending = yield* Queue.dropping<void>(1);
  const requests = sql<PendingThreadClose>`SELECT thread_id AS threadId, command_id AS commandId, action
   FROM orchestration_v2_pending_thread_closes`;
  // This map only suppresses idle event wakeups. SQLite owns the requests.
  const scheduled = new Map<ThreadId, CommandId>();
  const organize = Effect.fn("ThreadOrganization.organize")(function* (
    scope: McpInvocationScope,
    input: typeof OrganizeInput.Type,
  ) {
    const { threadId } = scope;
    const { action } = input;
    if (
      !organizationAccess.canAccess(scope) ||
      (input.threadId && input.threadId !== threadId) ||
      (input.environmentId && input.environmentId !== scope.environmentId)
    )
      return yield* Effect.fail("Select the current thread and environment.");
    if (input.snoozedUntil !== undefined && action !== "snooze")
      return yield* Effect.fail("Only snooze accepts a wake time.");
    const commandId = CommandId.make("agent-organize:" + (yield* crypto.randomUUIDv4));
    const current = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* query.getThreadShellById(threadId);
        const run = yield* caller(threadId, "organization");
        if (
          Option.isNone(row) ||
          row.value.archivedAt ||
          row.value.interactionMode === "plan" ||
          row.value.session?.status !== "running" ||
          !run ||
          run.stopped ||
          run.status !== "running" ||
          row.value.session.activeTurnId !== run.turnId ||
          row.value.session.providerInstanceId !== scope.providerInstanceId ||
          run.instanceId !== scope.providerInstanceId ||
          !organizationAccess.canAccess(scope)
        )
          return yield* Effect.fail("Organize this thread from a running turn outside Plan mode.");
        if (action === "settle" || action === "archive") {
          const expiresAt = (yield* Clock.currentTimeMillis) + expiry;
          yield* sql`INSERT INTO orchestration_v2_pending_thread_closes
         (thread_id,command_id,action,run_id,attempt_id,requested_sequence,expires_at)
         SELECT r.thread_id,${commandId},${action},r.run_id,json_extract(r.payload_json,'$.activeAttemptId'),
           (SELECT MAX(sequence) FROM orchestration_events WHERE aggregate_kind='thread' AND stream_id=r.thread_id),${expiresAt}
         FROM orchestration_v2_projection_runs r WHERE r.run_id=${run.runId}
         ON CONFLICT(thread_id) DO UPDATE SET command_id=excluded.command_id,action=excluded.action,
         run_id=excluded.run_id,attempt_id=excluded.attempt_id,requested_sequence=excluded.requested_sequence,
         expires_at=excluded.expires_at`;
        }
        return { projectId: row.value.projectId, run };
      }),
    );
    if (action === "settle" || action === "archive") {
      scheduled.set(threadId, commandId);
      yield* Queue.offer(pending, undefined);
      return action === "settle"
        ? ({ settlesWhenTurnEnds: true } as const)
        : ({ archivesWhenTurnEnds: true } as const);
    }
    const project = yield* query.getProjectShellById(current.projectId);
    if (Option.isNone(project)) return yield* Effect.fail("The project is unavailable.");
    const organizationCaller: ProviderCaller = {
      ...current.run,
      projectRoot: project.value.workspaceRoot,
      isCurrent: (thread) =>
        thread.projectId === current.projectId && organizationAccess.canAccess(scope),
    };
    const common = { threadId, commandId };
    const command: OrchestrationCommand =
      action === "snooze"
        ? {
            ...common,
            type: "thread.snooze",
            snoozedUntil: input.snoozedUntil ?? "9999-12-31T23:59:59.000Z",
          }
        : action === "unsnooze" || action === "unsettle"
          ? { ...common, type: `thread.${action}`, reason: "user" }
          : { ...common, type: `thread.${action}` };
    const { sequence } = yield* engine.dispatch(command, { organizationCaller });
    return { sequence };
  });
  const remove = Effect.fn("ThreadOrganization.remove")(function* ({
    commandId,
    threadId,
  }: PendingThreadClose) {
    yield* sql`DELETE FROM orchestration_v2_pending_thread_closes WHERE command_id=${commandId}`;
    if (scheduled.get(threadId) === commandId) scheduled.delete(threadId);
  });
  const processClose = Effect.fn("ThreadOrganization.processClose")(function* (
    request: PendingThreadClose,
  ) {
    const state = yield* closeState(sql, request);
    if (state === "cancel") return yield* remove(request);
    if (state === "wait" || !(yield* canCloseThread(query, request.threadId))) return;
    const { commandId, threadId, action } = request;
    // The engine checks the request again inside its serialized command queue.
    yield* engine.dispatch({ commandId, threadId, type: `thread.${action}` }, { afterRun: action });
    yield* remove(request);
    yield* engine.dispatch({
      type: "thread.session.stop",
      threadId,
      commandId: CommandId.make(`session-stop-for-${action}:${commandId}`),
      createdAt: DateTime.formatIso(yield* DateTime.now),
      ...(action === "settle" ? { onlyIfSettled: true } : { onlyIfArchived: true }),
    });
    if (action === "archive" && Option.isSome(terminals)) {
      const row = yield* query.getThreadShellById(threadId, { includeArchived: true });
      if (Option.isSome(row) && row.value.archivedAt)
        yield* terminals.value
          .close({ threadId })
          .pipe(
            Effect.catch((error) => Effect.logWarning("Could not close archived terminals", error)),
          );
    }
  });
  const sweepPending = Effect.gen(function* () {
    for (const request of yield* requests) {
      scheduled.set(request.threadId, request.commandId);
      yield* processClose(request).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Skipped deferred thread action", request.threadId, error),
        ),
      );
    }
  });
  return {
    organize,
    sweepPending,
    pending,
    hasPending: (id?: ThreadId) => (id ? scheduled.has(id) : scheduled.size > 0),
  };
});
