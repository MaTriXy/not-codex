import { ThreadId } from "@notcodex/contracts";
import {
  RelayAgentActivityPublishRateLimitedError,
  RelayAuthInvalidError,
  type RelayAgentActivityState,
} from "@notcodex/contracts/relay";
import { makeDrainableWorker } from "@notcodex/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import {
  ACTIVITY_LINK_ID,
  CLOUD_LINKED_USER_ID,
  PENDING_ACTIVITY,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
  isAgentActivityPublishingEnabledValue,
} from "../cloud/config.ts";

export interface ActivityLink {
  readonly key: string;
  readonly url: string;
  readonly issuer: string;
  readonly environmentCredential: string;
}

const encodeLink = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.NullOr(Schema.String))),
);
const pendingSchema = Schema.fromJsonString(
  Schema.Struct({
    key: Schema.String,
    threads: Schema.Array(ThreadId),
  }),
);
const decodePending = Schema.decodeUnknownOption(pendingSchema);
const encodePending = Schema.encodeEffect(pendingSchema);
const rejected = Schema.is(RelayAuthInvalidError);
const throttled = Schema.is(RelayAgentActivityPublishRateLimitedError);

const readLink = (secrets: ServerSecretStore["Service"]) =>
  Effect.gen(function* () {
    const read = (name: string) =>
      secrets.get(name).pipe(
        Effect.map(
          Option.match({
            onNone: () => null,
            onSome: (bytes) => new TextDecoder().decode(bytes),
          }),
        ),
      );
    // An unlinked server needs just one read. A linked server can enable
    // publishing from another process, so keep checking its setting.
    const environmentCredential = yield* read(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
    if (!environmentCredential) return "unlinked" as const;
    if (!isAgentActivityPublishingEnabledValue(yield* read(PUBLISH_AGENT_ACTIVITY_SECRET)))
      return null;
    const [url, issuer, user, epoch] = yield* Effect.all(
      [
        read(RELAY_URL_SECRET),
        read(RELAY_ISSUER_SECRET),
        read(CLOUD_LINKED_USER_ID),
        secrets.get(ACTIVITY_LINK_ID),
      ],
      { concurrency: "unbounded" },
    );
    if (!url) return null;
    // Never persist the credential. A refresh keeps the same owner and link.
    const key = yield* encodeLink([
      url,
      issuer ?? url,
      user,
      Option.isSome(epoch) ? Buffer.from(epoch.value).toString("hex") : null,
    ]);
    return { url, issuer: issuer ?? url, environmentCredential, key };
  });

export interface ActivityUpdate {
  readonly refresh: readonly ThreadId[];
  readonly hiddenChild: boolean;
  readonly resumed: boolean;
  readonly childRequest: boolean;
  readonly resultKey: string | null;
  readonly state: RelayAgentActivityState | null;
  readonly identity: string;
  readonly settledResult?: {
    readonly state: RelayAgentActivityState;
    readonly identity: string;
  } | null;
  readonly completedAt: string | null;
  readonly waitId: string | null;
}

const retryDelays = [1000, 2000, 4000, 8000, 16000];
const heartbeat = 4 * 60 * 1000;

// All sends, startup recovery and timers go through one worker. A queued
// item names the thread, never the payload that was current at enqueue time.
export const makeActivityDelivery = Effect.fn("AgentActivityDelivery.make")(function* <
  ReadError,
  ListError,
  SendError,
>(input: {
  reset: () => void;
  secrets: ServerSecretStore["Service"];
  read: (id: ThreadId) => Effect.Effect<ActivityUpdate, ReadError>;
  active: (completedAfter: string) => Effect.Effect<readonly ThreadId[], ListError>;
  send: (
    link: ActivityLink,
    id: ThreadId,
    state: RelayAgentActivityState | null,
  ) => Effect.Effect<void, SendError>;
}) {
  const scope = yield* Effect.scope;
  let linkedAt = yield* Clock.currentTimeMillis;
  let link: ActivityLink | null = null;
  let rejectedCredential: string | undefined;
  let initial = true;
  let needSnapshot = true;
  let nextSweep = linkedAt + heartbeat;
  let pausedUntil = 0;
  const paused = new Set<ThreadId>();
  const pending = new Set<ThreadId>();
  const published = new Map<
    ThreadId,
    {
      identity: string;
      phase: RelayAgentActivityState["phase"] | null;
      waitId: string | null;
      updatedAt: string | null;
    }
  >();
  // Clearing a child wait must not announce an already finished parent.
  const previousResults = new Map<ThreadId, string>();
  const due = new Set<ThreadId>();
  const holds = new Map<ThreadId, { identity: string; until: number; unseen?: boolean }>();
  const attempts = new Map<ThreadId, number>();
  // null requests a configuration check, including changes made by the CLI.
  type Job = ThreadId | null;
  const queued = new Map<Job, object>();
  const timers = new Map<Job, object>();
  let enqueue: (id: Job, fromSnapshot?: boolean) => Effect.Effect<void> = () => Effect.void;
  const schedule = (id: Job, ms: number) =>
    Effect.gen(function* () {
      const ticket = {};
      timers.set(id, ticket);
      yield* Effect.sleep(ms).pipe(
        Effect.andThen(
          Effect.suspend(() => (timers.get(id) === ticket ? enqueue(id) : Effect.void)),
        ),
        Effect.forkIn(scope),
      );
    });
  const save = (key: string) =>
    Effect.suspend(() =>
      pending.size === 0
        ? input.secrets.remove(PENDING_ACTIVITY)
        : encodePending({ key, threads: [...pending] }).pipe(
            Effect.flatMap((value) =>
              input.secrets.set(PENDING_ACTIVITY, new TextEncoder().encode(value)),
            ),
          ),
    );
  const mark = (key: string, id: ThreadId, needed: boolean) =>
    Effect.gen(function* () {
      if (pending.has(id) === needed) return;
      if (needed) pending.add(id);
      else pending.delete(id);
      yield* save(key).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (needed) pending.delete(id);
            else pending.add(id);
          }),
        ),
      );
    });

  const linked = yield* Queue.dropping<void>(1);
  let unlinked = false;
  const refresh = Effect.gen(function* () {
    const result = yield* readLink(input.secrets);
    const wasUnlinked = unlinked;
    unlinked = result === "unlinked";
    if (wasUnlinked && !unlinked) yield* Queue.offer(linked, undefined);
    const current = result === "unlinked" ? null : result;
    if (
      current?.key !== link?.key ||
      current?.environmentCredential !== link?.environmentCredential
    ) {
      const changedOwner = current?.key !== link?.key;
      // Invalidate timers and queued work from the old link before reading
      // recovery state. A revoked credential cannot silence its replacement.
      if (changedOwner && !initial) {
        linkedAt = yield* Clock.currentTimeMillis;
        nextSweep = linkedAt + heartbeat;
        input.reset();
        queued.clear();
        timers.clear();
        paused.clear();
        pending.clear();
        published.clear();
        attempts.clear();
        holds.clear();
        previousResults.clear();
        due.clear();
      }
      if (current && changedOwner) {
        const bytes = yield* input.secrets.get(PENDING_ACTIVITY);
        if (Option.isSome(bytes)) {
          const saved = decodePending(new TextDecoder().decode(bytes.value));
          if (Option.isSome(saved) && saved.value.key === current.key)
            for (const id of saved.value.threads) pending.add(id);
        }
      }
      needSnapshot = true;
      link = current;
    }
    initial = false;
    return current?.environmentCredential === rejectedCredential ? null : current;
  });

  const sweep = Effect.fnUntraced(function* (now: number) {
    if (needSnapshot) {
      // Consume the request before yielding. Another request during the
      // query must cause a new sweep, even if the link did not change.
      needSnapshot = false;
      const active = yield* input.active(DateTime.formatIso(DateTime.makeUnsafe(linkedAt))).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            needSnapshot = true;
          }),
        ),
      );
      // Route child waits before inspecting their parents or stale removals.
      // A manual catch-up must not postpone the next heartbeat.
      for (const id of new Set([...active, ...pending])) yield* enqueue(id, true);
    }
    if (now >= nextSweep) {
      nextSweep = now + heartbeat;
      for (const [id, last] of published) {
        if (last.phase === "starting" || last.phase === "running") due.add(id);
        else if (last.phase !== "waiting_for_approval" && last.phase !== "waiting_for_input")
          continue;
        yield* enqueue(id);
      }
    }
    if (now >= pausedUntil) {
      for (const id of paused) yield* enqueue(id);
      paused.clear();
    }
  });

  const deliver = Effect.fnUntraced(function* (
    current: ActivityLink,
    id: ThreadId,
    now: number,
    fromSnapshot: boolean,
  ) {
    const update = yield* input.read(id);
    for (const next of update.refresh) yield* enqueue(next);
    const last = published.get(id);
    // A hidden child normally has no relay row. Do not send a removal
    // for each of its events. A previous result still needs clearing.
    if (
      (fromSnapshot || update.hiddenChild) &&
      !update.state &&
      !last &&
      !pending.has(id) &&
      !attempts.has(id)
    )
      return;

    // Settlement can race the hold. Finish the already observed run once,
    // then remove its card. Never revive a different result or a stopped run.
    const held = holds.get(id);
    // A side chat that resumes inside its first hold never put a card on
    // the relay. Keep removals for recovered or uncertain deliveries.
    if (update.resumed && held?.unseen && !attempts.has(id)) {
      yield* mark(current.key, id, false);
      holds.delete(id);
      return;
    }
    const settled =
      update.settledResult && held?.identity === update.settledResult.identity
        ? update.settledResult
        : null;
    if (update.resultKey === null || previousResults.get(id) !== update.resultKey)
      previousResults.delete(id);
    if (
      update.childRequest &&
      update.resultKey &&
      update.completedAt &&
      update.state &&
      Date.parse(update.completedAt) <= Date.parse(update.state.updatedAt)
    ) {
      previousResults.set(id, update.resultKey);
    }
    const oldResult =
      previousResults.has(id) &&
      (update.state?.phase === "completed" || update.state?.phase === "failed");
    const { state, identity } = oldResult ? { state: null, identity: "null" } : (settled ?? update);
    const { waitId } = update;
    const terminal = state?.phase === "completed" || state?.phase === "failed";
    // A snapshot taken after restart must not announce historical results.
    if (
      terminal &&
      !last &&
      !pending.has(id) &&
      !(update.completedAt && Date.parse(update.completedAt) > linkedAt)
    )
      return;
    // A failed response does not prove that the relay kept the old state.
    if (last?.identity === identity && !due.has(id) && !attempts.has(id)) {
      holds.delete(id);
      yield* mark(current.key, id, false);
      return;
    }
    const unseen = !last && !pending.has(id) && !attempts.has(id);
    if (terminal || !state) yield* mark(current.key, id, true);
    // A continuation or a transient missing row can arrive immediately after
    // the terminal event. Confirm the same result on a fresh snapshot.
    // Clear a previous side chat result immediately on resume. Otherwise
    // two quick runs can appear as one uninterrupted completed state.
    if ((!state && !update.resumed) || state?.phase === "completed") {
      const prior = holds.get(id);
      const until = prior?.identity === identity ? prior.until : now + 5000;
      if (now < until) {
        holds.set(id, { identity, until, unseen: prior?.unseen ?? unseen });
        yield* schedule(id, until - now);
        return;
      }
    }
    const waiting = state?.phase === "waiting_for_input" || state?.phase === "waiting_for_approval";
    const renewing = due.has(id) && (state?.phase === "running" || state?.phase === "starting");
    const payload = renewing
      ? { ...state, updatedAt: DateTime.formatIso(DateTime.makeUnsafe(now)) }
      : state && waiting && last?.phase === state.phase && last.waitId === waitId && last.updatedAt
        ? { ...state, updatedAt: last.updatedAt }
        : state;
    // Even if the response is lost, the relay may have received this state.
    if (held?.unseen) held.unseen = false;
    yield* input.send(current, id, payload).pipe(Effect.timeout("10 seconds"));
    holds.delete(id);
    due.delete(id);
    published.set(id, {
      identity,
      phase: state?.phase ?? null,
      waitId,
      updatedAt: payload?.updatedAt ?? null,
    });
    if (settled) {
      holds.set(id, { identity: update.identity, until: now + 5000 });
      yield* schedule(id, 5000);
    } else yield* mark(current.key, id, false);
  });

  const process = Effect.fnUntraced(function* ({
    id,
    ticket,
    fromSnapshot,
  }: {
    id: Job;
    ticket: object;
    fromSnapshot: boolean;
  }) {
    if (queued.get(id) !== ticket) return;
    queued.delete(id);
    if (id !== null) timers.delete(id);
    yield* Effect.gen(function* () {
      const previous = link;
      const current = yield* refresh;
      if (!current) return;
      const now = yield* Clock.currentTimeMillis;
      if (id === null) return yield* sweep(now);
      if (previous && previous.key !== current.key) return yield* sweep(now);
      if (now < pausedUntil) {
        // The thread can finish or disappear while this whole environment
        // is paused. Include it in restart recovery, even without a timer.
        yield* mark(current.key, id, true);
        paused.add(id);
        return;
      }
      yield* deliver(current, id, now, fromSnapshot);
      attempts.delete(id);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause)) return;
          if (id === null) {
            yield* Effect.logWarning("Could not refresh agent activity");
            return;
          }
          const error = Option.getOrUndefined(Cause.findErrorOption(cause));
          if (rejected(error) && error.reason === "not_authorized") {
            rejectedCredential = link?.environmentCredential;
            timers.clear();
            attempts.clear();
            yield* Effect.logWarning("Not Codex Connect rejected the current activity link");
            return;
          }
          if (throttled(error)) {
            const delay = error.retryAfterSeconds * 1000;
            pausedUntil = (yield* Clock.currentTimeMillis) + delay;
            paused.add(id);
            yield* schedule(null, delay);
            return;
          }
          const failures = attempts.get(id) ?? 0;
          attempts.set(id, failures + 1);
          if (failures === 0 || failures === retryDelays.length)
            yield* Effect.logWarning("Retrying agent activity delivery", { threadId: id });
          yield* schedule(id, retryDelays[failures] ?? 60000);
        }),
      ),
      Effect.withSpan("AgentAwarenessRelay.publishThread"),
    );
  });
  const worker = yield* makeDrainableWorker(process);
  enqueue = (id, fromSnapshot = false) =>
    Effect.suspend(() => {
      if (queued.has(id)) return Effect.void;
      const ticket = {};
      queued.set(id, ticket);
      return worker.enqueue({ id, ticket, fromSnapshot });
    });
  return {
    enqueue,
    requestCatchUp: () =>
      Effect.suspend(() => {
        needSnapshot = true;
        return enqueue(null);
      }),
    drain: worker.drain,
    publish: (id: Job) => enqueue(id).pipe(Effect.andThen(worker.drain)),
    watch: Effect.gen(function* () {
      yield* Effect.sleep("1 second");
      let delay = 5000;
      while (true) {
        yield* enqueue(null);
        // A catch-up request or a thread event can discover a link during
        // a long sleep. Restore the normal poll interval immediately.
        if (unlinked) yield* Effect.race(Effect.sleep(delay), Queue.take(linked));
        else yield* Effect.sleep(5000);
        delay = unlinked ? Math.min(60000, delay * 2) : 5000;
      }
    }),
  };
});
