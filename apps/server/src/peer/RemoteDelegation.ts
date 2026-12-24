import type {
  PendingRequestInput,
  PendingRequestResult,
} from "../orchestration-v2/DelegatedQuestions.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { remoteQuestions } from "./RemoteQuestions.ts";
import type { EnvironmentId, ProviderInstanceId, ThreadId, RunId } from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { PeerLinks } from "./PeerLinks.ts";
import {
  type PeerTaskRequest,
  PeerSubmission,
  RemoteResult,
  type PeerTaskOperation,
} from "./TaskProtocol.ts";
import { allowedModes } from "../orchestration-v2/DelegationCatalog.ts";
import {
  DelegatedTaskError,
  taskAccess,
  type DelegateInput,
  type ThreadSendInput,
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
const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(PeerSubmission));
const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(PeerSubmission));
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
  const feed = (yield* ProjectionSnapshotQuery).linkedTaskFeed;
  const changed = (parent: ThreadId) => feed?.changed(parent) ?? Effect.void;
  const questions = remoteQuestions(sql);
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
    const request = row.request && !row.cancel ? yield* decodeRequest(row.request) : undefined;
    const operation: PeerTaskOperation = row.cancel
      ? { name: "task_cancel", arguments: { taskId } }
      : !request
        ? { name: "task_status", arguments: { taskId } }
        : "message" in request
          ? { name: "notcodex_thread_send", arguments: request }
          : { name: "delegate_task", arguments: request };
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
      if (!row.failures) yield* changed(row.parent);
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
    // A live instruction shares its active task's notice. If the provider
    // returns it unread, the recovered queue entry has its own run instead.
    const joined = finished && "liveOwnerTaskId" in result && !!result.liveOwnerTaskId;
    const { pendingQuestionRequestIds: pending, ...stored } =
      "pendingQuestionRequestIds" in result
        ? result
        : { ...result, pendingQuestionRequestIds: undefined };
    const encoded = yield* encodeResult(stored);
    const child = "childThreadId" in result ? result.childThreadId : null;
    const model = "model" in result ? (result.model ?? null) : null;
    const started = result.status === "running";
    const timestamp = DateTime.formatIso(DateTime.makeUnsafe(at));
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const [accepted] =
          yield* sql`UPDATE peer_outgoing_tasks SET child_thread_id=coalesce(${child},child_thread_id),panel_model=coalesce(${model},panel_model),
 started_at=coalesce(started_at,${started ? timestamp : null}),completed_at=${finished ? timestamp : null},
 deliver_after=CASE WHEN ${Number(joined)} THEN -1 ELSE deliver_after END,lease_until=0,request_json=NULL,result_json=${encoded},finished=${Number(finished)},failures=0,
 next_check=CASE WHEN cancel_requested=1 THEN ${at} ELSE ${at + 2000} END WHERE task_id=${taskId} AND lease_until=${lease}
    RETURNING cancel_requested,detached`;
        if (accepted && !finished && !accepted.cancel_requested && !accepted.detached)
          yield* questions.reconcile(taskId, pending ?? []);
      }),
    );
    if (row.failures || row.result !== encoded || row.cancel) yield* changed(row.parent);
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
    waiting = false,
  ) {
    const row = yield* owned(scope, id);
    if (row.finished && acknowledge)
      yield* sql`UPDATE peer_outgoing_tasks SET deliver_after=-1 WHERE task_id=${id}`;
    const value = row.result ? yield* decodeResult(row.result) : receipt(row);
    if (value.workState === "needs_input" && "childThreadId" in value) {
      const ids = yield* questions.list(id);
      if (acknowledge) yield* questions.acknowledge(ids, waiting);
      if (ids.length) return { ...value, pendingQuestionRequestIds: ids };
    }
    return value;
  });
  const control = Effect.fn("RemoteDelegation.control")(function* (
    parent: Parent,
    scope: McpInvocationScope,
    id: string,
    cancel = false,
    waiting = false,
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
    return yield* result(scope, id, true, waiting);
  });
  const persist = Effect.fn("RemoteDelegation.persist")(function* (
    scope: McpInvocationScope,
    { parent, source }: Effect.Success<ReturnType<Parent["remoteParent"]>>,
    environmentId: EnvironmentId,
    secret: string,
    request: PeerSubmission,
    fingerprint: string,
    panel: { title: string | null; role: string | null; model: string | null },
    delay?: number,
  ) {
    const taskId = request.taskId;
    if (!taskAccess.canAccess(scope)) return yield* unknown();
    const body = yield* encodeRequest(request);
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT OR IGNORE INTO peer_outgoing_tasks(task_id,environment_id,secret_name,parent_thread_id,parent_run_id,provider_instance_id,fingerprint,request_json,next_check,deliver_after,panel_title,panel_role,panel_model,requested_at,child_thread_id)
 SELECT ${taskId},${environmentId},${secret},${parent.id},${source.runId},${scope.providerInstanceId},${fingerprint},${body},0,${delay === undefined ? 0 : now + delay + 1000},
 ${panel.title},${panel.role},${panel.model},${DateTime.formatIso(DateTime.makeUnsafe(now))},${"threadId" in request ? request.threadId : null}
 FROM peer_links l JOIN orchestration_v2_projection_runs r ON r.run_id=${source.runId} AND r.thread_id=${parent.id} AND r.status='running'
 JOIN projection_threads t ON t.thread_id=r.thread_id AND t.deleted_at IS NULL AND t.archived_at IS NULL
 JOIN projection_thread_sessions s ON s.thread_id=t.thread_id AND s.active_turn_id=${source.turnId}
 WHERE l.secret_name=${secret} AND t.runtime_mode=${parent.runtimeMode}
 AND s.runtime_mode=${parent.session!.runtimeMode} AND t.interaction_mode<>'plan'
 AND s.provider_instance_id=${scope.providerInstanceId}
 AND NOT EXISTS (SELECT 1 FROM orchestration_events e JOIN orchestration_events start ON start.event_id=r.run_id
 WHERE e.aggregate_kind='thread' AND e.stream_id=t.thread_id AND e.sequence>start.sequence
 AND (e.event_type='thread.session-stop-requested' OR (e.event_type='thread.turn-interrupt-requested'
 AND json_extract(e.payload_json,'$.queuedMessageId') IS NULL
 AND coalesce(json_extract(e.payload_json,'$.runId'),r.run_id)=r.run_id)))`;
    yield* changed(parent.id);
  });
  const send = Effect.fn("RemoteDelegation.send")(function* (
    tasks: Parent,
    scope: McpInvocationScope,
    input: typeof ThreadSendInput.Type,
  ) {
    const current = yield* tasks.remoteParent(scope);
    const requestId = input.clientRequestId ?? (yield* crypto.randomUUIDv4);
    const taskId =
      "remote-" +
      (yield* hash([
        scope.environmentId,
        scope.threadId,
        scope.providerInstanceId,
        "send",
        requestId,
      ]));
    const mode = input.mode ?? "auto";
    const freshContext = !!input.freshContext;
    const fingerprint = yield* hash([
      input.environmentId,
      input.threadId,
      input.message,
      mode,
      freshContext,
    ]);
    const previous = yield* read(taskId);
    if (!previous) {
      // SQLite selects the row with MAX(rowid) per environment. A second
      // match makes a thread-only address ambiguous.
      const rows = yield* sql<{
        environmentId: EnvironmentId;
        secret: string;
        title: string | null;
        role: string | null;
        model: string | null;
        sourceTaskId: string;
        unread: number;
      }>`SELECT n.environment_id AS environmentId,n.secret_name AS secret,n.task_id AS sourceTaskId,n.panel_title AS title,n.panel_role AS role,n.panel_model AS model,
      n.finished=1 AND n.deliver_after>=0 AS unread
      FROM peer_outgoing_tasks n JOIN peer_links l ON l.secret_name=n.secret_name AND l.environment_id=n.environment_id
      WHERE n.parent_thread_id=${scope.threadId} AND n.provider_instance_id=${scope.providerInstanceId} AND n.detached=0
      AND json_extract(n.result_json,'$.childThreadId')=${input.threadId}
      ${input.environmentId ? sql`AND n.environment_id=${input.environmentId}` : sql``}
      AND json_extract(n.result_json,'$.liveOwnerTaskId') IS NULL
      GROUP BY n.environment_id ORDER BY MAX(n.rowid) DESC LIMIT 2`;
      const source = rows[0];
      if (!source || rows.some((r) => r.environmentId !== source.environmentId))
        return yield* unknown();
      if (source.unread)
        return yield* fail(
          "Read the previous remote result with task_status before sending a follow-up.",
        );
      const modes = allowedModes(current.parent.runtimeMode, current.parent.session!.runtimeMode);
      const senderMode = modes.at(-1);
      if (!senderMode) return yield* unknown();
      yield* persist(
        scope,
        current,
        source.environmentId,
        source.secret,
        {
          taskId,
          sourceTaskId: source.sourceTaskId,
          threadId: input.threadId,
          message: input.message,
          mode,
          freshContext,
          senderMode,
        },
        fingerprint,
        source,
      );
    }
    const accepted = yield* owned(scope, taskId);
    if (accepted.fingerprint !== fingerprint)
      return yield* fail("This request ID belongs to another message.");
    yield* follow(taskId);
    yield* tasks.discoveryParent(scope);
    const sent = yield* result(scope, taskId, false);
    if ("liveOwnerTaskId" in sent && sent.liveOwnerTaskId) {
      yield* owned(scope, sent.liveOwnerTaskId);
      return { ...sent, taskId: sent.liveOwnerTaskId };
    }
    return sent;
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
          // Keep an inherited selection with no options clear on the receiver.
          // Never forward private local options to another environment.
          ...(selection.options === undefined &&
          provider.providerInstanceId === inherited.instanceId &&
          model === inherited.model &&
          !inherited.options?.length
            ? { options: [] }
            : {}),
          providerInstanceId: provider.providerInstanceId,
          ...(model ? { model } : {}),
        },
      };
      yield* persist(
        scope,
        { parent, source },
        environmentId,
        link.secret,
        request,
        fingerprint,
        { title: input.title ?? null, role: input.role ?? null, model: model ?? null },
        waiting ? waitMs : undefined,
      );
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
      let value = yield* result(scope, taskId, waiting, waiting);
      if (!waiting) return value;
      while (value.workState === "working") {
        const left = deadline - (yield* Clock.currentTimeMillis);
        if (left <= 0) return { ...value, waitTimedOut: true };
        yield* Effect.sleep(Math.min(500, left));
        value = yield* control(tasks, scope, taskId, false, true);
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
  const pendingRequest = Effect.fn("RemoteDelegation.pendingRequest")(function* (
    tasks: Parent,
    scope: McpInvocationScope,
    input: typeof PendingRequestInput.Type,
  ) {
    const { action, threadId, environmentId, requestId, answers } = input;
    if (action === "respond") yield* tasks.remoteParent(scope);
    else yield* tasks.discoveryParent(scope);
    const find = () =>
      questions.lookup(
        scope.threadId,
        scope.providerInstanceId,
        threadId,
        environmentId,
        action === "list" ? undefined : requestId,
      );
    const rows = yield* find();
    if (!taskAccess.canAccess(scope)) return yield* unknown();
    if (action === "list")
      return { requestIds: rows.map((r) => r.id) } satisfies typeof PendingRequestResult.Type;
    const item = rows[0];
    if (!requestId || !item) return yield* fail("This linked question is no longer pending.");
    if (action === "respond" && !answers) return yield* fail("Provide one answer per question.");
    const reply = yield* links.question(item.environment, item.secret, {
      taskId: item.taskId,
      threadId,
      action,
      requestId: item.remoteId,
      ...(action === "respond" ? { answers } : {}),
    });
    if ("sequence" in reply) {
      yield* questions.answered(item.taskId, requestId);
      return { sequence: reply.sequence };
    }
    yield* tasks.discoveryParent(scope);
    if (!(yield* find()).length) return yield* unknown();
    yield* questions.acknowledge([requestId]);
    return { requestId, questions: reply.questions };
  });
  return { delegate, send, control, sweep, pendingRequest };
});
