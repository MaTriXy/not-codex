import { assert, it } from "@effect/vitest";
import { makeTaskGrant } from "./TaskGrant.ts";
import { EnvironmentId, RunId, ThreadId, ProjectId } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { readTaskOutput, outputOwner, outputChange } from "./TaskOutput.ts";
import { encodeOutputLine } from "./TaskProtocol.ts";
import { decodeTaskOutput } from "./PeerMcpClient.ts";

const taskId = "remote-" + "a".repeat(64);
const input = { taskId, childThreadId: ThreadId.make("child"), runId: RunId.make("run") };
const target = {
  taskId,
  childThreadId: input.childThreadId,
  threadId: ThreadId.make("parent"),
  environmentId: EnvironmentId.make("env"),
};
const snapshot = {
  kind: "snapshot",
  text: "Build 🦊",
  status: "running",
  truncated: false,
} as const;
it("sends only a suffix and replaces edits, state changes and lost grants", () => {
  assert.deepStrictEqual(outputChange(undefined, snapshot), snapshot);
  assert.isNull(outputChange(snapshot, { ...snapshot }));
  assert.deepStrictEqual(outputChange(snapshot, { ...snapshot, text: snapshot.text + " done" }), {
    kind: "append",
    text: " done",
    status: "running",
    truncated: false,
    offset: 8,
  });
  assert.equal(outputChange(snapshot, { ...snapshot, text: "Replaced" })?.kind, "snapshot");
  assert.deepStrictEqual(outputChange(snapshot, { ...snapshot, status: "completed" }), {
    kind: "append",
    text: "",
    offset: 8,
    status: "completed",
    truncated: false,
  });
  assert.equal(outputChange(snapshot, undefined)?.kind, "unavailable");
});
it.effect("decodes split UTF-8 and heartbeats, refusing oversized or malformed records", () =>
  Effect.gen(function* () {
    const bytes = new TextEncoder().encode(encodeOutputLine(snapshot) + "\nnull\n");
    const output = yield* decodeTaskOutput(
      Stream.fromIterable(Array.from(bytes, (b) => Uint8Array.of(b))),
    ).pipe(Stream.runCollect);
    assert.deepStrictEqual(output, [snapshot, null]);
    for (const body of [
      new Uint8Array(200000),
      new TextEncoder().encode('{"kind":"append","offset":-1,"text":"bad"}\n'),
    ]) {
      assert.isTrue(yield* Effect.isFailure(Stream.runDrain(decodeTaskOutput(Stream.make(body)))));
    }
  }),
);

it.layer(NodeSqliteClient.layerMemory())("Linked task result", (it) => {
  it.effect(
    "matches both receipts and never returns another turn, project, client or attempt",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 86 });
        yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
 VALUES ('project','Project','/repo','[]','begin','now')`;
        yield* sql`INSERT INTO projection_threads(thread_id,project_id,title,model_selection_json,created_at,updated_at)
 VALUES ('child','project','Child','{}','begin','now'),('parent','project','Parent','{}','begin','now')`;
        yield* sql`INSERT INTO peer_clients(id,token_hash,name,access,issued_at,expires_at)
 VALUES ('client','fixture','Client','approval-required',0,9999999999999)`;
        yield* sql`INSERT INTO peer_task_grants(client_id,project_id,workspace_root,project_created_at,runtime_mode) VALUES ('client','project','/repo','begin','approval-required')`;
        yield* runMigrations();
        yield* sql`INSERT INTO orchestration_v2_projection_runs
 (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
 VALUES ('run','child',1,'codex','codex','running','now','{}'),('root','parent',1,'codex','codex','completed','now','{}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
 (attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_instance_id,provider_thread_id,provider_turn_id,status,payload_json)
 VALUES ('a','child','run',1,'node','codex','codex','native','earlier','superseded','{}'),
 ('b','child','run',2,'node','codex','codex','native','correct','running','{}')`;
        yield* sql`INSERT INTO peer_received_tasks(client_id,task_id,fingerprint,thread_id,run_id)
 VALUES ('client',${taskId},'fixture','child','run')`;
        yield* sql`INSERT INTO projection_thread_messages(message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
 VALUES ('answer','child','correct','assistant','Build 🦊',1,'1','1'),
 ('prompt','child','correct','user','unshared',0,'2','2'),
 ('different','child','later','assistant','unshared',0,'3','3'),
 ('other','parent','correct','assistant','unshared',0,'4','4'),
 ('retry','child','earlier','assistant','unshared',0,'5','5')`;
        const read = readTaskOutput(sql, "client", input);
        assert.deepStrictEqual(yield* read, snapshot);
        const history = readTaskOutput(sql, "client", { ...input, history: {} });
        const grants = yield* makeTaskGrant;
        const share = grants.setHistory("client", ProjectId.make("project"), true);
        const hide = grants.setHistory("client", ProjectId.make("project"), false);
        assert.isUndefined(yield* history);
        assert.isFalse(yield* grants.setHistory("client", ProjectId.make("other"), true));
        assert.isTrue(yield* share);
        assert.isTrue((yield* history)?.historyEnabled);
        assert.deepStrictEqual(outputChange(snapshot, yield* read), {
          kind: "append",
          offset: 8,
          text: "",
          truncated: false,
          status: "running",
          historyEnabled: true,
        });
        assert.isTrue(yield* hide);
        assert.isUndefined(yield* history);
        assert.deepStrictEqual(yield* read, snapshot);
        assert.isUndefined(yield* readTaskOutput(sql, "unknown", input));
        assert.isUndefined(
          yield* readTaskOutput(sql, "client", {
            ...input,
            childThreadId: ThreadId.make("parent"),
          }),
        );
        assert.isUndefined(
          yield* readTaskOutput(sql, "client", { ...input, runId: RunId.make("root") }),
        );
        yield* sql`UPDATE projection_thread_messages SET text=${"🦊".repeat(16001)} WHERE message_id='answer'`;
        const long = yield* read;
        assert.equal(long?.truncated, true);
        assert.equal(long?.text, "🦊".repeat(16000));
        yield* sql`UPDATE peer_received_tasks SET detached=1`;
        assert.isUndefined(yield* read);
        yield* sql`UPDATE peer_received_tasks SET detached=0`;
        yield* sql`UPDATE projection_projects SET workspace_root='/moved'`;
        assert.isUndefined(yield* read);
        assert.isFalse(yield* share);
        yield* sql`UPDATE projection_projects SET workspace_root='/repo'`;
        assert.isTrue(yield* share);
        yield* sql`UPDATE peer_clients SET access='read-only'`;
        assert.isUndefined(yield* read);
        assert.isUndefined(yield* history);
        assert.isFalse(yield* share);
        yield* sql`UPDATE peer_clients SET access='approval-required',expires_at=0`;
        assert.isUndefined(yield* history);
        assert.isFalse(yield* share);
        assert.isTrue(yield* hide);
        assert.isUndefined(yield* read);
        yield* sql`INSERT INTO peer_links(environment_id,label,urls_json,access,secret_name,linked_at,expires_at)
 VALUES('env','Remote','[]','approval-required','credential',0,9999999999999)`;
        yield* sql`INSERT INTO peer_outgoing_tasks(task_id,environment_id,secret_name,parent_thread_id,parent_run_id,provider_instance_id,
 fingerprint,result_json,next_check,deliver_after,child_thread_id)
 VALUES(${taskId},'env','credential','parent','root','codex','fixture','{"runId":"run","childThreadId":"child"}',0,-1,'child')`;
        const owned = outputOwner(sql, target);
        assert.deepStrictEqual({ ...(yield* owned) }, { secret: "credential", runId: "run" });
        assert.isUndefined(
          yield* outputOwner(sql, { ...target, threadId: ThreadId.make("other") }),
        );
        assert.isUndefined(
          yield* outputOwner(sql, { ...target, environmentId: EnvironmentId.make("other") }),
        );
        yield* sql`UPDATE peer_outgoing_tasks SET detached=1`;
        assert.isUndefined(yield* owned);
        yield* sql`UPDATE peer_outgoing_tasks SET detached=0`;
        yield* sql`UPDATE peer_links SET secret_name='replaced'`;
        assert.isUndefined(yield* owned);
      }),
  );
});
