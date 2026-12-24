import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  EnvironmentId,
  type VcsListRefsResult,
} from "@notcodex/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { type ClientCacheKind, MobileDatabase } from "../persistence/mobile-database";
import { make } from "./environment-cache-store";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const REFS: VcsListRefsResult = {
  refs: [
    {
      name: "main",
      current: true,
      isDefault: true,
      worktreePath: "/repo",
    },
  ],
  isRepo: true,
  hasPrimaryRemote: true,
  nextCursor: null,
  totalCount: 1,
};

function cacheId(environmentId: EnvironmentId, kind: ClientCacheKind, cacheKey: string) {
  return `${environmentId}:${kind}:${cacheKey}`;
}

function makeDatabase() {
  const values = new Map<string, string>();
  const removed: Array<string> = [];
  const database = MobileDatabase.of({
    loadCache: (environmentId, kind, cacheKey) =>
      Effect.succeed(Option.fromUndefinedOr(values.get(cacheId(environmentId, kind, cacheKey)))),
    saveCache: (environmentId, kind, cacheKey, _schemaVersion, payload) =>
      Effect.sync(() => {
        values.set(cacheId(environmentId, kind, cacheKey), payload);
      }),
    removeCache: (environmentId, kind, cacheKey) =>
      Effect.sync(() => {
        const id = cacheId(environmentId, kind, cacheKey);
        removed.push(id);
        values.delete(id);
      }),
    clearEnvironmentCache: (environmentId) =>
      Effect.sync(() => {
        for (const key of values.keys()) {
          if (key.startsWith(`${environmentId}:`)) values.delete(key);
        }
      }),
    clearAllCaches: Effect.sync(() => values.clear()),
    inspectCaches: Effect.succeed([]),
    loadPreferencesJson: Effect.succeed(Option.none()),
    savePreferencesJson: () => Effect.void,
  });
  return { database, removed, values };
}

describe("mobile SQLite environment cache store", () => {
  it.effect("refreshes only older idle pages of the same log without replacing a live page", () =>
    Effect.gen(function* () {
      const memory = makeDatabase();
      const store = yield* make().pipe(Effect.provideService(MobileDatabase, memory.database));
      const stubThread = {
        id: ThreadId.make("thread-1"),
        projectId: ProjectId.make("project-1"),
        title: "Test Thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        latestTurn: null,
        createdAt: "2026-04-01T00:00:00.000Z",
        updatedAt: "2026-04-01T00:00:00.000Z",
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        session: null,
      } as const;

      const thread = {
        ...stubThread,
        deletedAt: null,
        messages: [],
        proposedPlans: [],
        activities: [],
        checkpoints: [],
      };
      const save = (sequence: number, log = "log", wanted = true) =>
        store.saveThread(
          ENVIRONMENT_ID,
          {
            thread,
            eventLogId: log,
            snapshotSequence: sequence,
            page: { snapshotSequence: sequence, hasMore: true, beforeCursor: "older" },
          },
          () => wanted,
        );
      const read = () =>
        store.loadThread(ENVIRONMENT_ID, thread.id).pipe(Effect.map(Option.getOrThrow));
      yield* save(1);
      yield* save(3);
      expect((yield* read()).snapshotSequence).toBe(3);
      yield* save(4, "other");
      yield* save(2);
      yield* save(5, "log", false);
      expect((yield* read()).snapshotSequence).toBe(3);
      yield* store.saveThread(ENVIRONMENT_ID, { thread, eventLogId: "log", snapshotSequence: 4 });
      yield* save(4);
      expect((yield* read()).page).toBeUndefined();
    }),
  );
  it.effect(
    "keeps the server origin with the saved shell and accepts earlier offline-only rows",
    () =>
      Effect.gen(function* () {
        const memory = makeDatabase();
        const store = yield* make().pipe(Effect.provideService(MobileDatabase, memory.database));
        const origin = { serverVersion: "1.2.3", databaseMigration: 86, snapshotAt: 12345 };
        const shell = {
          eventLogId: "log",
          snapshotSequence: 7,
          projectIdentities: "identities",
          projects: [],
          threads: [],
          updatedAt: "2026-12-01T00:00:00.000Z",
        };
        yield* store.saveShell(ENVIRONMENT_ID, shell, origin);
        expect(yield* store.loadShell(ENVIRONMENT_ID)).toEqual(Option.some({ ...shell, origin }));
        const key = cacheId(ENVIRONMENT_ID, "shell", "snapshot");
        memory.values.set(
          key,
          JSON.stringify({ environmentId: ENVIRONMENT_ID, schemaVersion: 1, snapshot: shell }),
        );
        expect(yield* store.loadShell(ENVIRONMENT_ID)).toEqual(Option.some(shell));
        memory.values.set(
          key,
          JSON.stringify({ environmentId: "another", schemaVersion: 1, snapshot: shell, origin }),
        );
        expect(yield* store.loadShell(ENVIRONMENT_ID)).toEqual(Option.none());
      }),
  );

  it.effect("round-trips schema-validated VCS refs", () =>
    Effect.gen(function* () {
      const memory = makeDatabase();
      const store = yield* make().pipe(Effect.provideService(MobileDatabase, memory.database));

      yield* store.saveVcsRefs(ENVIRONMENT_ID, "/repo", REFS);

      expect(yield* store.loadVcsRefs(ENVIRONMENT_ID, "/repo")).toEqual(Option.some(REFS));
    }),
  );

  it.effect("deletes a corrupt cache record and treats it as a miss", () =>
    Effect.gen(function* () {
      const memory = makeDatabase();
      const store = yield* make().pipe(Effect.provideService(MobileDatabase, memory.database));
      const id = cacheId(ENVIRONMENT_ID, "vcs-refs", "/repo");
      memory.values.set(id, "{not-json");

      expect(yield* store.loadVcsRefs(ENVIRONMENT_ID, "/repo")).toEqual(Option.none());
      expect(memory.removed).toEqual([id]);
    }),
  );

  it.effect("clears one environment without touching another", () =>
    Effect.gen(function* () {
      const memory = makeDatabase();
      const store = yield* make().pipe(Effect.provideService(MobileDatabase, memory.database));
      const otherEnvironmentId = EnvironmentId.make("environment-2");
      yield* store.saveVcsRefs(ENVIRONMENT_ID, "/repo", REFS);
      yield* store.saveVcsRefs(otherEnvironmentId, "/repo", REFS);

      yield* store.clear(ENVIRONMENT_ID);

      expect(yield* store.loadVcsRefs(ENVIRONMENT_ID, "/repo")).toEqual(Option.none());
      expect(yield* store.loadVcsRefs(otherEnvironmentId, "/repo")).toEqual(Option.some(REFS));
    }),
  );
});
