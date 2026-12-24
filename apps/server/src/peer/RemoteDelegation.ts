import type { EnvironmentId, ProviderInstanceId, ThreadId, RunId } from "@notcodex/contracts";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { PeerLinks } from "./PeerLinks.ts";
import { PeerTaskRequest, RemoteResult, type PeerTaskOperation } from "./TaskProtocol.ts";
import { allowedModes } from "../orchestration-v2/DelegationCatalog.ts";
import {
  DelegatedTaskError,
  taskAccess,
  type DelegateInput,
  type makeDelegatedTasks,
} from "../orchestration-v2/DelegatedTasks.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";

type Parent = Pick<Effect.Success<typeof makeDelegatedTasks>, "remoteParent" | "discoveryParent">;
type Row = {
  taskId: string;
  parent: ThreadId;
  instance: ProviderInstanceId;
  source: RunId;
  environmentId: EnvironmentId;
  secret: string;
  fingerprint: string;
  request: string | null;
  result: string | null;
  cancel: number;
  finished: number;
  failures: number;
};
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(PeerTaskRequest));
const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(PeerTaskRequest));
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(RemoteResult));
const decodeResult = Schema.decodeUnknownEffect(Schema.fromJsonString(RemoteResult));
const encodeFingerprint = Schema.encodeEffect(Schema.UnknownFromJsonString);
const fail = (message: string) => new DelegatedTaskError({ message });
const unknown = () => fail("Unknown linked task for this parent.");
const receipt = (row: Row): RemoteResult => ({
  taskId: row.taskId,
  environmentId: row.environmentId,
  status: "submitting",
  workState: "working",
});

export const makeRemoteDelegation = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const links = yield* PeerLinks;
  const crypto = yield* Crypto.Crypto;
  const hash = Effect.fn("RemoteDelegation.hash")(function* (values: unknown[]) {
    const text = yield* encodeFingerprint(values);
    return Encoding.encodeHex(yield* crypto.digest("SHA-256", new TextEncoder().encode(text)));
  });
  const fields = sql`task_id AS taskId,parent_thread_id AS parent,provider_instance_id AS instance,parent_run_id AS source,environment_id AS environmentId,secret_name AS secret,fingerprint,request_json AS request,result_json AS result,cancel_requested AS cancel,finished,failures`;
  const read = (id: string) =>
    sql<Row>`SELECT ${fields} FROM peer_outgoing_tasks WHERE task_id=${id} AND detached=0`.pipe(
      Effect.map((rows) => rows[0]),
    );
  // Lease one request before network I/O. A process that exits after the
  // receiver commits retries the same request ID when the lease expires.
  const follow = Effect.fn("RemoteDelegation.follow")(function* (taskId: string) {
    const now = yield* Clock.currentTimeMillis;
    const lease = now + 60000;
    const [row] = yield* sql<Row>`UPDATE peer_outgoing_tasks SET lease_until=${lease}
 WHERE task_id=${taskId} AND finished=0 AND next_check<=${now} AND lease_until<=${now} RETURNING ${fields}`;
    if (!row) return;
    const operation: PeerTaskOperation = row.cancel
      ? { name: "task_cancel", arguments: { taskId } }
      : row.request
        ? { name: "delegate_task", arguments: yield* decodeRequest(row.request) }
        : { name: "task_status", arguments: { taskId } };
    const response = yield* links
      .task(row.environmentId, row.secret, operation)
      .pipe(Effect.result);
    const at = yield* Clock.currentTimeMillis;
    if (
      response._tag === "Failure" &&
      (response.failure.reason === "unreachable" || response.failure.reason === "storage")
    ) {
      const delay = Math.min(60000, 1000 * 2 ** Math.min(row.failures, 6));
      yield* sql`UPDATE peer_outgoing_tasks SET lease_until=0,failures=failures+1,next_check=${at + delay} WHERE task_id=${taskId} AND lease_until=${lease}`;
      return;
    }
    const result: RemoteResult =
      response._tag === "Success"
        ? { ...response.success, environmentId: row.environmentId }
        : {
            ...receipt(row),
            status: "failed",
            workState: "result_available",
            summary: response.failure.message,
          };
    const finished = result.workState === "result_available";
    yield* sql`UPDATE peer_outgoing_tasks SET lease_until=0,request_json=NULL,result_json=${yield* encodeResult(result)},finished=${Number(finished)},failures=0,
 next_check=CASE WHEN cancel_requested=1 THEN ${at} ELSE ${at + 2000} END WHERE task_id=${taskId} AND lease_until=${lease}`;
  });
  const sweep = Effect.gen(function* () {
    const due = yield* sql<{
      taskId: string;
    }>`SELECT task_id AS taskId FROM peer_outgoing_tasks WHERE finished=0 AND next_check<=${yield* Clock.currentTimeMillis} AND lease_until<=${yield* Clock.currentTimeMillis} ORDER BY next_check LIMIT 24`;
    yield* Effect.forEach(
      due,
      (r) =>
        follow(r.taskId).pipe(
          Effect.catch(() => Effect.logWarning("Could not update a linked task.")),
        ),
      { concurrency: 4, discard: true },
    );
  });
  const owned = Effect.fn("RemoteDelegation.owned")(function* (
    scope: McpInvocationScope,
    id: string,
  ) {
    const row = yield* read(id);
    if (
      !row ||
      row.parent !== scope.threadId ||
      row.instance !== scope.providerInstanceId ||
      !taskAccess.canAccess(scope)
    )
      return yield* unknown();
    return row;
  });
  const result = Effect.fn("RemoteDelegation.result")(function* (
    scope: McpInvocationScope,
    id: string,
    acknowledge: boolean,
  ) {
    const row = yield* owned(scope, id);
    if (row.finished && acknowledge)
      yield* sql`UPDATE peer_outgoing_tasks SET deliver_after=-1 WHERE task_id=${id}`;
    return row.result ? yield* decodeResult(row.result) : receipt(row);
  });
  const control = Effect.fn("RemoteDelegation.control")(function* (
    parent: Parent,
    scope: McpInvocationScope,
    id: string,
    cancel = false,
  ) {
    if (cancel) yield* parent.remoteParent(scope);
    else yield* parent.discoveryParent(scope);
    const row = yield* owned(scope, id);
    if (!row.finished) {
      if (cancel)
        yield* sql`UPDATE peer_outgoing_tasks SET cancel_requested=1,next_check=0 WHERE task_id=${id} AND finished=0`;
      yield* follow(id);
    }
    yield* parent.discoveryParent(scope);
    return yield* result(scope, id, true);
  });
  const delegate = Effect.fn("RemoteDelegation.delegate")(function* (
    tasks: Parent,
    scope: McpInvocationScope,
    input: typeof DelegateInput.Type,
  ) {
    const target = input.target;
    if (!target?.environmentId || target.environmentId === scope.environmentId)
      return yield* fail("Select another linked environment.");
    const { environmentId, projectId, ...selection } = target;
    const first = yield* tasks.remoteParent(scope);
    const requestId = input.clientRequestId ?? (yield* crypto.randomUUIDv4);
    const taskId =
      "remote-" +
      (yield* hash([scope.environmentId, scope.threadId, scope.providerInstanceId, requestId]));
    const fingerprint = yield* hash([
      input.task,
      input.title,
      input.role,
      input.isolation,
      input.runtimeMode,
      input.interactionMode,
      target,
    ]);
    const waitMs = Math.max(0, Math.min(45000, Math.floor(input.timeoutMs ?? 45000)));
    const waiting = input.mode === "wait";
    const previous = yield* read(taskId);
    if (!previous) {
      const [link] = yield* sql<{
        secret: string;
      }>`SELECT secret_name AS secret FROM peer_links WHERE environment_id=${environmentId} AND access<>'read-only'`;
      if (!link) return yield* fail("A writable environment link is required.");
      const capabilities = yield* links.inspect(environmentId);
      if (
        !capabilities.remoteDelegation ||
        !capabilities.taskProjectId ||
        (projectId && projectId !== capabilities.taskProjectId)
      )
        return yield* fail("The other server must grant access to this project.");
      const { parent, source } = yield* tasks.remoteParent(scope);
      if (source.runId !== first.source.runId || source.turnId !== first.source.turnId)
        return yield* unknown();
      const inherited = parent.modelSelection;
      const instance =
        selection.providerInstanceId ?? (!selection.driverKind ? inherited.instanceId : undefined);
      const provider = capabilities.providers.find(
        (p) =>
          p.canRunChildTask &&
          (!instance || p.providerInstanceId === instance) &&
          (!selection.driverKind || selection.driverKind === p.driverKind),
      );
      if (!provider) return yield* fail("Select an available provider on the linked environment.");
      const modes = allowedModes(parent.runtimeMode, parent.session!.runtimeMode).filter((mode) =>
        provider.runtimeModes.includes(mode),
      );
      const runtimeMode =
        input.runtimeMode && input.runtimeMode !== "inherit" ? input.runtimeMode : modes.at(-1);
      if (!runtimeMode || !modes.includes(runtimeMode))
        return yield* fail("The task exceeds the parent or link permissions.");
      const model =
        selection.model ??
        (provider.providerInstanceId === inherited.instanceId ? inherited.model : undefined);
      const request: PeerTaskRequest = {
        taskId,
        projectId: capabilities.taskProjectId,
        task: input.task,
        ...(input.title ? { title: input.title } : {}),
        runtimeMode,
        interactionMode: input.interactionMode === "plan" ? "plan" : "default",
        isolation: input.isolation ?? "shared",
        target: {
          ...selection,
          providerInstanceId: provider.providerInstanceId,
          ...(model ? { model } : {}),
        },
      };
      const body = yield* encodeRequest(request);
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT OR IGNORE INTO peer_outgoing_tasks(task_id,environment_id,secret_name,parent_thread_id,parent_run_id,provider_instance_id,fingerprint,request_json,next_check,deliver_after)
 SELECT ${taskId},${environmentId},${link.secret},${parent.id},${source.runId},${scope.providerInstanceId},${fingerprint},${body},0,${waiting ? now + waitMs + 1000 : 0}
 FROM peer_links l JOIN orchestration_v2_projection_runs r ON r.run_id=${source.runId} AND r.thread_id=${parent.id} AND r.status='running'
 JOIN projection_threads t ON t.thread_id=r.thread_id AND t.deleted_at IS NULL AND t.archived_at IS NULL
 JOIN projection_thread_sessions s ON s.thread_id=t.thread_id AND s.active_turn_id=${source.turnId}
 WHERE l.secret_name=${link.secret} AND t.runtime_mode=${parent.runtimeMode}
 AND s.runtime_mode=${parent.session!.runtimeMode} AND t.interaction_mode<>'plan'
 AND s.provider_instance_id=${scope.providerInstanceId}
 AND NOT EXISTS (SELECT 1 FROM orchestration_events e JOIN orchestration_events start ON start.event_id=r.run_id
 WHERE e.aggregate_kind='thread' AND e.stream_id=t.thread_id AND e.sequence>start.sequence
 AND (e.event_type='thread.session-stop-requested' OR (e.event_type='thread.turn-interrupt-requested'
 AND json_extract(e.payload_json,'$.queuedMessageId') IS NULL
 AND coalesce(json_extract(e.payload_json,'$.runId'),r.run_id)=r.run_id)))`;
    }
    const accepted = yield* owned(scope, taskId);
    if (accepted.fingerprint !== fingerprint)
      return yield* fail("This request ID belongs to a different task.");
    const deadline = (yield* Clock.currentTimeMillis) + waitMs;
    if (waiting)
      yield* sql`UPDATE peer_outgoing_tasks SET deliver_after=${deadline + 1000} WHERE task_id=${taskId} AND deliver_after>=0`;
    const run = Effect.gen(function* () {
      yield* follow(taskId);
      yield* tasks.discoveryParent(scope);
      let value = yield* result(scope, taskId, waiting);
      if (!waiting) return value;
      while (value.workState === "working") {
        const left = deadline - (yield* Clock.currentTimeMillis);
        if (left <= 0) return { ...value, waitTimedOut: true };
        yield* Effect.sleep(Math.min(500, left));
        value = yield* control(tasks, scope, taskId);
      }
      return value;
    });
    return yield* run.pipe(
      Effect.ensuring(
        waiting
          ? sql`UPDATE peer_outgoing_tasks SET deliver_after=0 WHERE task_id=${taskId} AND deliver_after=${deadline + 1000}`.pipe(
              Effect.ignore,
            )
          : Effect.void,
      ),
    );
  });
  return { delegate, control, sweep };
});
