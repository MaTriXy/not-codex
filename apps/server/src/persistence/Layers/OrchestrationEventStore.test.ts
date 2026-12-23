import { CommandId, EventId, ProjectId, ThreadId, TurnId } from "@notcodex/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PersistenceDecodeError } from "../Errors.ts";
import { OrchestrationEventStore } from "../Services/OrchestrationEventStore.ts";
import { OrchestrationEventStoreLive } from "./OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "./Sqlite.ts";
const isPersistenceDecodeError = Schema.is(PersistenceDecodeError);

const layer = it.layer(
  OrchestrationEventStoreLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);

layer("Subscription replay", (it) => {
  it.effect(
    "resumes only visible thread events across a large unrelated gap and stops at the captured head",
    () =>
      Effect.gen(function* () {
        const store = yield* OrchestrationEventStore;
        const sql = yield* SqlClient.SqlClient;
        const threadId = ThreadId.make("replay");
        const now = "2026-01-01T00:00:00.000Z";
        const base = {
          aggregateKind: "thread" as const,
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
        };
        const first = yield* store.append({
          ...base,
          eventId: EventId.make("hold"),
          type: "thread.turn-interrupt-requested",
          payload: { threadId, turnId: TurnId.make("active"), holdQueue: true, createdAt: now },
        });
        // Unrelated rows deliberately have undecodable payloads.
        yield* sql`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1100)
        INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
        SELECT 'noise-'||n,'thread','other',n,'thread.message-sent',${now},'server','{}','{}' FROM seq`;
        yield* store.append({
          ...base,
          eventId: EventId.make("title"),
          type: "thread.meta-updated",
          payload: { threadId, title: "Only in shell", updatedAt: now },
        });
        const release = yield* store.append({
          ...base,
          eventId: EventId.make("release"),
          type: "thread.meta-updated",
          payload: { threadId, queueRelease: {}, updatedAt: now },
        });
        yield* store.append({
          ...base,
          eventId: EventId.make("later"),
          type: "thread.archived",
          payload: { threadId, archivedAt: now, updatedAt: now },
        });
        assert.deepEqual(
          yield* store.replayThread(threadId, first.sequence - 1, release.sequence),
          [first, release],
        );
        assert.deepEqual(
          yield* store.replayThread(threadId, first.sequence, release.sequence - 1),
          [],
        );
        assert.isUndefined(yield* store.replayThread(threadId, release.sequence, first.sequence));
        assert.isUndefined(yield* store.replayShell(first.sequence, release.sequence));
        const shell = yield* store.replayShell(release.sequence - 2, release.sequence);
        assert.deepEqual(
          shell?.map((row) => row.sequence),
          [release.sequence - 1, release.sequence],
        );
        assert.isFalse("payload" in shell![0]!);
      }),
  );
  it.effect("falls back before decoding a replay past its event count or raw byte budget", () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("budget");
      const now = "2026-01-01T00:00:00.000Z";
      const [first] = yield* sql<{
        sequence: number;
      }>`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<129)
        INSERT INTO orchestration_events(event_id,aggregate_kind,stream_id,stream_version,event_type,occurred_at,actor_kind,payload_json,metadata_json)
        SELECT 'budget-'||n,'thread',${threadId},n,'thread.archived',${now},'server',json_object('threadId',${threadId},'archivedAt',${now},'updatedAt',${now}),'{}' FROM seq RETURNING sequence`;
      const after = first!.sequence - 1;
      assert.lengthOf((yield* store.replayThread(threadId, after, after + 128))!, 128);
      assert.isUndefined(yield* store.replayThread(threadId, after, after + 129));
      yield* sql`UPDATE orchestration_events SET payload_json=json_object('tooLarge',${"é".repeat(530000)}) WHERE sequence=${after + 1}`;
      assert.isUndefined(yield* store.replayThread(threadId, after, after + 1));
      yield* sql`UPDATE orchestration_events SET payload_json=json_object('tooLarge',${"x".repeat(8 * 1024 * 1024)}) WHERE sequence=${after + 1}`;
      assert.isUndefined(yield* store.replayShell(after, after + 1));
      yield* sql`DELETE FROM orchestration_events WHERE sequence=${after + 2}`;
      assert.isUndefined(yield* store.replayShell(after + 1, after + 3));
    }),
  );
});
layer("OrchestrationEventStore", (it) => {
  it.effect("stores json columns as strings and replays CLI-origin events", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-01-01T00:00:00.000Z";

      const appended = yield* eventStore.append({
        type: "project.created",
        eventId: EventId.make("evt-store-roundtrip"),
        aggregateKind: "project",
        aggregateId: ProjectId.make("project-roundtrip"),
        occurredAt: now,
        commandId: CommandId.make("cmd-store-roundtrip"),
        causationEventId: null,
        correlationId: CommandId.make("cmd-store-roundtrip"),
        metadata: {
          adapterKey: "codex",
          origin: {
            surface: "cli",
          },
        },
        payload: {
          projectId: ProjectId.make("project-roundtrip"),
          title: "Roundtrip Project",
          workspaceRoot: "/tmp/project-roundtrip",
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });

      const storedRows = yield* sql<{
        readonly payloadJson: string;
        readonly metadataJson: string;
      }>`
        SELECT
          payload_json AS "payloadJson",
          metadata_json AS "metadataJson"
        FROM orchestration_events
        WHERE event_id = ${appended.eventId}
      `;
      assert.equal(storedRows.length, 1);
      assert.equal(typeof storedRows[0]?.payloadJson, "string");
      assert.equal(typeof storedRows[0]?.metadataJson, "string");

      const replayed = yield* Stream.runCollect(eventStore.readFromSequence(0, 10)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      );
      assert.equal(replayed.length, 1);
      assert.equal(replayed[0]?.type, "project.created");
      assert.equal(replayed[0]?.metadata.adapterKey, "codex");
      assert.deepEqual(replayed[0]?.metadata.origin, { surface: "cli" });
    }),
  );

  it.effect("fails with PersistenceDecodeError when stored json is invalid", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-01-01T00:00:00.000Z";

      yield* sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json
        )
        VALUES (
          ${EventId.make("evt-store-invalid-json")},
          ${"project"},
          ${ProjectId.make("project-invalid-json")},
          ${0},
          ${"project.created"},
          ${now},
          ${CommandId.make("cmd-store-invalid-json")},
          ${null},
          ${null},
          ${"server"},
          ${"{"},
          ${"{}"}
        )
      `;

      const replayResult = yield* Effect.result(
        Stream.runCollect(eventStore.readFromSequence(0, 10)),
      );
      assert.equal(replayResult._tag, "Failure");
      if (replayResult._tag === "Failure") {
        assert.ok(isPersistenceDecodeError(replayResult.failure));
        assert.ok(
          replayResult.failure.operation.includes(
            "OrchestrationEventStore.readFromSequence:decodeRows",
          ),
        );
      }
    }),
  );
});
