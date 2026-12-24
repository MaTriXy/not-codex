import type {
  OrchestrationShellSnapshot,
  OrchestrationThread,
  OrchestrationThreadShell,
  ThreadId,
} from "@notcodex/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { ThreadSnapshotLoader } from "./threadSnapshotHttp.ts";

export const INITIAL_THREAD_USER_TURN_LIMIT = 10;
const MAX_IDLE_PAGES_PER_UPDATE = 8;

export function shouldPersistThread(thread: Pick<OrchestrationThread, "session">): boolean {
  const status = thread.session?.status;
  return status !== "starting" && status !== "running";
}

function working(row: OrchestrationThreadShell) {
  return !shouldPersistThread(row) || row.latestTurn?.state === "running";
}

function eligible(row: OrchestrationThreadShell, now: string) {
  return (
    !row.archivedAt &&
    row.settledOverride !== "settled" &&
    !working(row) &&
    !effectiveSnoozed(row, { now })
  );
}

// Compare complete lists only. Replay can report thousands of old completions
// and can include several starts and finishes for a single thread.
export function threadsThatWentIdle(
  before: OrchestrationShellSnapshot,
  after: OrchestrationShellSnapshot,
  now: string,
) {
  if (
    !after.eventLogId ||
    before.eventLogId !== after.eventLogId ||
    after.snapshotSequence <= before.snapshotSequence ||
    before.threads === after.threads
  )
    return [];
  const previous = new Map(before.threads.map((row) => [row.id, row]));
  return after.threads
    .filter((row) => {
      const old = previous.get(row.id);
      if (old === row || !eligible(row, now)) return false;
      if (old && working(old)) return true;
      const turn = row.latestTurn;
      return (
        !!turn?.completedAt &&
        (old?.latestTurn?.turnId !== turn.turnId || !old.latestTurn.completedAt)
      );
    })
    .sort((a, b) =>
      (b.latestTurn?.completedAt ?? "").localeCompare(a.latestTurn?.completedAt ?? ""),
    )
    .slice(0, MAX_IDLE_PAGES_PER_UPDATE);
}

type Supervisor = EnvironmentSupervisor["Service"];
// A reader owns its thread from before its first cache read through the final
// save on eviction. A reader that opens and closes during HTTP also wins.
const owners = new WeakMap<Supervisor, Map<ThreadId, { readers: number }>>();
function threadOwners(supervisor: Supervisor) {
  let held = owners.get(supervisor);
  if (!held) {
    held = new Map();
    owners.set(supervisor, held);
  }
  return held;
}
export function holdThreadPage(supervisor: Supervisor, id: ThreadId) {
  const held = threadOwners(supervisor);
  return Effect.acquireRelease(
    Effect.sync(() => {
      const entry = held.get(id) ?? { readers: 0 };
      entry.readers++;
      held.set(id, entry);
      return entry;
    }),
    (entry) =>
      Effect.sync(() => {
        if (--entry.readers === 0) held.delete(id);
      }),
  );
}

// Run in the shell scope, never open a subscription or keep a provider session
// alive for an unseen thread. Read one page at a time per environment.
export const makeIdleThreadPageSaver = Effect.fn("IdleThreadPages.make")(function* (
  cached: OrchestrationShellSnapshot | undefined,
  live: () => OrchestrationShellSnapshot | undefined,
) {
  const loader = yield* Effect.serviceOption(ThreadSnapshotLoader);
  if (Option.isNone(loader)) return (_: OrchestrationShellSnapshot) => Effect.void;
  const supervisor = yield* EnvironmentSupervisor;
  const cache = yield* EnvironmentCacheStore;
  const held = threadOwners(supervisor);
  const changes = yield* Queue.sliding<void>(1);
  let previous = cached;
  const refresh = Effect.fn("IdleThreadPages.refresh")(function* () {
    yield* Queue.take(changes);
    yield* Effect.sleep("150 millis");
    const current = live();
    if (!current) return;
    const baseline = previous;
    previous = current;
    if (!baseline) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = threadsThatWentIdle(baseline, current, now);
    if (rows.length === 0) return;
    const session = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.session));
    const prepared = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.prepared));
    if (!session || !prepared) return;
    const config = yield* Effect.option(session.initialConfig);
    if (!Option.exists(config, (value) => value.threadSnapshotPagination === true)) return;
    yield* Effect.forEach(
      rows,
      (row) =>
        Effect.gen(function* () {
          if (held.has(row.id)) return;
          const entry = { readers: 0 };
          held.set(row.id, entry);
          const wanted = () => {
            if (
              held.get(row.id) !== entry ||
              entry.readers !== 0 ||
              Option.getOrNull(SubscriptionRef.getUnsafe(supervisor.session)) !== session ||
              Option.getOrNull(SubscriptionRef.getUnsafe(supervisor.prepared)) !== prepared
            )
              return false;
            const latest = live();
            if (!latest || latest.eventLogId !== current.eventLogId) return false;
            const thread = latest.threads.find((t) => t.id === row.id);
            return (
              !!thread &&
              thread.projectId === row.projectId &&
              thread.createdAt === row.createdAt &&
              thread.latestTurn?.turnId === row.latestTurn?.turnId &&
              eligible(thread, now)
            );
          };
          yield* Effect.gen(function* () {
            if (!wanted()) return;
            const result = yield* loader.value.load(prepared, row.id, {
              turnLimit: INITIAL_THREAD_USER_TURN_LIMIT,
            });
            if (Option.isNone(result) || !wanted()) return;
            const page = result.value;
            if (
              !page.page ||
              page.page.snapshotSequence !== page.snapshotSequence ||
              page.snapshotSequence < current.snapshotSequence ||
              page.eventLogId !== current.eventLogId ||
              page.thread.id !== row.id ||
              page.thread.projectId !== row.projectId ||
              page.thread.createdAt !== row.createdAt ||
              page.thread.deletedAt ||
              page.thread.archivedAt ||
              page.thread.latestTurn?.turnId !== row.latestTurn?.turnId ||
              page.thread.latestTurn?.state === "running" ||
              !shouldPersistThread(page.thread)
            )
              return;
            yield* cache.saveThread(supervisor.target.environmentId, page, wanted);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (held.get(row.id) === entry && entry.readers === 0) held.delete(row.id);
              }),
            ),
            Effect.ignore,
          );
        }),
      { concurrency: 1, discard: true },
    );
  });
  yield* refresh().pipe(Effect.forever, Effect.forkScoped);
  return (snapshot: OrchestrationShellSnapshot) => {
    if (!previous || previous.eventLogId !== snapshot.eventLogId) {
      previous = snapshot;
      return Effect.void;
    }
    return previous.threads === snapshot.threads
      ? Effect.void
      : Queue.offer(changes, undefined).pipe(Effect.asVoid);
  };
});
