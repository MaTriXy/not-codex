import * as NodeSqlite from "node:sqlite";
import { EnvironmentId } from "@notcodex/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

const openDatabaseAsync = vi.hoisted(() => vi.fn());

vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));

import { decodeLegacyCacheRecord, make } from "./mobile-database";

describe("mobile database legacy cache migration", () => {
  it.effect("protects a concurrent reader's write and removal in SQLite", () =>
    Effect.gen(function* () {
      const sqlite = new NodeSqlite.DatabaseSync(":memory:");
      sqlite.exec("PRAGMA user_version = 1");
      const execAsync = async (query: string) => sqlite.exec(query);
      openDatabaseAsync.mockResolvedValueOnce({
        execAsync,
        getFirstAsync: async (query: string, ...args: string[]) =>
          sqlite.prepare(query).get(...args),
        runAsync: async (query: string, ...args: (string | number)[]) =>
          sqlite.prepare(query).run(...args),
        withExclusiveTransactionAsync: async (
          run: (db: { execAsync: typeof execAsync }) => Promise<void>,
        ) => run({ execAsync }),
        closeAsync: async () => sqlite.close(),
      });
      const database = yield* make;
      const id = EnvironmentId.make("env");
      const put = (payload: string, expected?: Option.Option<string>) =>
        database.saveCache(id, "thread", "offscreen", 3, payload, expected);
      const read = () => database.loadCache(id, "thread", "offscreen");
      yield* put("initial", Option.none());
      yield* put("fresh", Option.some("initial"));
      expect(yield* read()).toEqual(Option.some("fresh"));
      yield* put("foreground");
      yield* put("stale", Option.some("fresh"));
      yield* put("delayed-insert", Option.none());
      expect(yield* read()).toEqual(Option.some("foreground"));
      yield* database.removeCache(id, "thread", "offscreen");
      yield* put("deleted", Option.some("foreground"));
      expect(yield* read()).toEqual(Option.none());
    }),
  );

  it.effect("keeps acquisition failures typed on database operations", () =>
    Effect.scoped(
      Effect.gen(function* () {
        openDatabaseAsync.mockRejectedValueOnce(new Error("SQLite unavailable"));

        const database = yield* make;
        const result = yield* Effect.result(database.loadPreferencesJson);

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "MobileDatabaseError", operation: "open" },
        });
      }),
    ),
  );

  it("maps legacy thread records to their SQLite identity", () => {
    const payload = JSON.stringify({
      schemaVersion: 2,
      environmentId: "environment-1",
      threadId: "thread-1",
      snapshot: {},
    });

    expect(decodeLegacyCacheRecord("connection-thread-snapshots", payload)).toEqual({
      environmentId: "environment-1",
      kind: "thread",
      cacheKey: "thread-1",
      schemaVersion: 2,
      payload,
    });
  });

  it("preserves the old shell payload for schema decoding after migration", () => {
    const payload = JSON.stringify({
      schemaVersion: 1,
      environmentId: "environment-1",
      snapshotReceivedAt: "2026-07-01T00:00:00.000Z",
      snapshot: {},
    });

    expect(decodeLegacyCacheRecord("shell-snapshots", payload)).toEqual({
      environmentId: "environment-1",
      kind: "shell",
      cacheKey: "snapshot",
      schemaVersion: 1,
      payload,
    });
  });

  it("skips malformed legacy records", () => {
    expect(decodeLegacyCacheRecord("connection-vcs-refs", "{not-json")).toBeNull();
    expect(
      decodeLegacyCacheRecord(
        "connection-vcs-refs",
        JSON.stringify({ schemaVersion: 1, environmentId: "environment-1" }),
      ),
    ).toBeNull();
  });
});
