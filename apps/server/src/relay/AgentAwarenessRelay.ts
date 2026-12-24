import type {
  EnvironmentId,
  OrchestrationEvent,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ThreadId,
} from "@notcodex/contracts";
import {
  RelayApi,
  type RelayAgentActivityPublishProofPayload,
  type RelayAgentActivityState,
} from "@notcodex/contracts/relay";
import {
  projectThreadAwareness,
  threadRequestPhase,
  type AgentAwarenessChildWait,
  type AgentAwarenessRun,
} from "@notcodex/shared/agentAwareness";
import { makeChildWaits } from "./ChildWaits.ts";
import { makeActivityDelivery, type ActivityLink } from "./AgentActivityDelivery.ts";
import { withRelayClientTracing } from "@notcodex/shared/relayTracing";
import {
  normalizeRelayIssuer,
  RELAY_ACTIVITY_PUBLISH_TYP,
  signRelayJwt,
} from "@notcodex/shared/relayJwt";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientRequest from "effect/unstable/http/HttpClientRequest";
import * as HttpApiClient from "effect/unstable/httpapi/HttpApiClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { isAgentActivityPublishingEnabledValue } from "../cloud/config.ts";
import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEngine from "../orchestration/Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { forkParked } from "../serverActivation.ts";

export class AgentAwarenessRelay extends Context.Service<
  AgentAwarenessRelay,
  {
    readonly requestCatchUp: () => Effect.Effect<void>;
    readonly publishThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("notcodex/relay/AgentAwarenessRelay") {}

export function eventThreadId(event: OrchestrationEvent): ThreadId | null {
  const payload = event.payload as { readonly threadId?: unknown };
  if (typeof payload.threadId === "string") {
    return payload.threadId as ThreadId;
  }
  if (event.aggregateKind === "thread" && typeof event.aggregateId === "string") {
    return event.aggregateId as ThreadId;
  }
  return null;
}

export function shouldPublishAgentAwarenessEvent(event: OrchestrationEvent): boolean {
  switch (event.type) {
    case "thread.message-sent":
    case "thread.turn-start-requested":
      // These events express intent to start work, but the shell still contains
      // the previous turn's terminal state until the provider acknowledges the
      // new turn. Publishing that snapshot can queue a fresh "Done" alert just
      // before the real running state arrives. Provider lifecycle events publish
      // the authoritative starting/running state instead.
      return false;
    // Changing list visibility must not re-announce an old result.
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.proposed-plan-upserted":
    case "thread.runtime-mode-set":
    case "thread.interaction-mode-set":
      return false;
    case "thread.activity-appended":
      return (
        event.payload.activity.kind === "task.started" ||
        event.payload.activity.kind === "task.updated" ||
        event.payload.activity.kind === "task.completed" ||
        event.payload.activity.kind === "approval.requested" ||
        event.payload.activity.kind === "approval.resolved" ||
        event.payload.activity.kind === "provider.approval.respond.failed" ||
        event.payload.activity.kind === "user-input.requested" ||
        event.payload.activity.kind === "user-input.resolved" ||
        event.payload.activity.kind === "runtime.error"
      );
    default:
      return true;
  }
}

export function agentAwarenessPublishIdentity(
  state: RelayAgentActivityState | null,
  key?: string | null,
): string {
  if (state === null) {
    return "null";
  }
  const { updatedAt: _updatedAt, ...meaningfulState } = state;
  return JSON.stringify([meaningfulState, key]);
}

export function isAgentActivityPublishingEnabled(value: string | null): boolean {
  return isAgentActivityPublishingEnabledValue(value);
}

export function resolveAgentActivityPublishingStartupState(input: {
  readonly relayConfigured: boolean;
  readonly publishEnabled: boolean;
}): "waiting-for-link" | "disabled" | "enabled" {
  if (!input.relayConfigured) {
    return "waiting-for-link";
  }
  return input.publishEnabled ? "enabled" : "disabled";
}

const RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH = 160;
const REDACTED_RELAY_AGENT_FAILURE_DETAIL = "The agent run failed.";

export function sanitizeRelayAgentActivityState(
  state: RelayAgentActivityState | null,
): RelayAgentActivityState | null {
  if (state === null) {
    return null;
  }
  const { detail: _detail, ...rest } = state;
  const detail = (state.phase === "failed" ? REDACTED_RELAY_AGENT_FAILURE_DETAIL : state.detail)
    ?.trim()
    .slice(0, RELAY_AGENT_ACTIVITY_DETAIL_MAX_LENGTH)
    .trim();
  return detail ? { ...rest, detail } : rest;
}

function relayEnvironmentClient(token: string) {
  return HttpClient.mapRequest(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
}

function deliveryStats(
  deliveries: ReadonlyArray<{
    readonly ok: boolean;
    readonly queued?: boolean | undefined;
    readonly kind: string;
    readonly apnsStatus?: number | null;
    readonly apnsReason?: string | null;
  }>,
) {
  let queued = 0;
  let successful = 0;
  let failed = 0;
  const failedReasons: string[] = [];
  const kinds = new Set<string>();

  for (const delivery of deliveries) {
    kinds.add(delivery.kind);
    if (delivery.queued) {
      queued += 1;
      continue;
    }
    if (delivery.ok) {
      successful += 1;
      continue;
    }
    failed += 1;
    failedReasons.push(`${delivery.apnsStatus ?? "transport"}:${delivery.apnsReason ?? "unknown"}`);
  }

  return {
    total: deliveries.length,
    queued,
    successful,
    failed,
    kinds: [...kinds],
    failedReasons,
  };
}

export function signRelayAgentActivityPublishProof(input: {
  readonly privateKey: string;
  readonly payload: RelayAgentActivityPublishProofPayload;
}) {
  return signRelayJwt({
    privateKey: input.privateKey,
    typ: RELAY_ACTIVITY_PUBLISH_TYP,
    payload: input.payload,
  });
}

const makePublishProof = Effect.fn("makePublishProof")(function* (input: {
  readonly privateKey: string;
  readonly relayIssuer: string;
  readonly environmentId: string;
  readonly threadId: ThreadId;
  readonly state: RelayAgentActivityState | null;
  readonly jti: string;
}) {
  const now = yield* DateTime.now;
  const expiresAt = DateTime.add(now, { minutes: 5 });
  const payload = {
    iss: `notcodex-env:${input.environmentId}`,
    aud: normalizeRelayIssuer(input.relayIssuer),
    sub: input.environmentId,
    jti: input.jti,
    iat: Math.floor(now.epochMilliseconds / 1_000),
    exp: Math.floor(expiresAt.epochMilliseconds / 1_000),
    environmentId: input.environmentId as RelayAgentActivityPublishProofPayload["environmentId"],
    threadId: input.threadId,
    state: input.state,
  } satisfies RelayAgentActivityPublishProofPayload;
  return yield* signRelayAgentActivityPublishProof({ privateKey: input.privateKey, payload });
});

// Compact, log-safe view of the fields the awareness phase ladder reads.
export function describeThreadShellForAwareness(
  thread: Option.Option<OrchestrationThreadShell>,
): Record<string, unknown> {
  if (Option.isNone(thread)) {
    return { found: false };
  }
  const shell = thread.value;
  return {
    found: true,
    sessionStatus: shell.session?.status ?? null,
    sessionActiveTurnId: shell.session?.activeTurnId ?? null,
    latestTurnId: shell.latestTurn?.turnId ?? null,
    latestTurnState: shell.latestTurn?.state ?? null,
    latestTurnCompletedAt: shell.latestTurn?.completedAt ?? null,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
  };
}

export function resolveAgentAwarenessRelayPublishSnapshot(input: {
  readonly childWait?: AgentAwarenessChildWait | null;
  readonly run?: AgentAwarenessRun | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly thread: Option.Option<OrchestrationThreadShell>;
  readonly project: Option.Option<OrchestrationProjectShell>;
}): {
  readonly projectId: string | null;
  readonly state: RelayAgentActivityState | null;
  readonly reason: "snapshot" | "thread-not-found" | "project-not-found";
} {
  if (Option.isNone(input.thread)) {
    return {
      projectId: null,
      state: null,
      reason: "thread-not-found",
    };
  }
  if (Option.isNone(input.project)) {
    return {
      projectId: input.thread.value.projectId,
      state: null,
      reason: "project-not-found",
    };
  }
  return {
    projectId: input.thread.value.projectId,
    state: sanitizeRelayAgentActivityState(
      projectThreadAwareness({
        environmentId: input.environmentId,
        project: input.project.value,
        run: input.run ?? null,
        childWait: input.childWait ?? null,
        thread: input.thread.value,
      }),
    ),
    reason: "snapshot",
  };
}

export function resolveAgentAwarenessRelayActiveThreadIds(input: {
  readonly environmentId: EnvironmentId;
  readonly completedAfter?: string;
  readonly projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title">>;
  readonly threads: ReadonlyArray<OrchestrationThreadShell>;
}): ReadonlyArray<ThreadId> {
  const projectById = new Map(input.projects.map((project) => [project.id, project]));
  return input.threads
    .filter((thread) => {
      const project = projectById.get(thread.projectId);
      if (!project) {
        return false;
      }
      const phase = projectThreadAwareness({
        environmentId: input.environmentId,
        project,
        thread,
      })?.phase;
      if (phase === "completed" || phase === "failed")
        return (
          !!input.completedAfter &&
          !!thread.latestTurn?.completedAt &&
          Date.parse(thread.latestTurn.completedAt) > Date.parse(input.completedAfter)
        );
      return phase !== undefined;
    })
    .map((thread) => thread.id);
}

export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const snapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
  const crypto = yield* Crypto.Crypto;
  const cloudLinkKeyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets);
  const environmentId = yield* serverEnvironment.getEnvironmentId;
  const active = Effect.fnUntraced(function* (after: string) {
    if (snapshotQuery.getAwarenessThreadIds)
      return yield* snapshotQuery.getAwarenessThreadIds(after);
    const snapshot = yield* snapshotQuery.getShellSnapshot();
    return resolveAgentAwarenessRelayActiveThreadIds({
      environmentId,
      completedAfter: after,
      projects: snapshot.projects,
      threads: snapshot.threads,
    });
  });
  const waits = makeChildWaits((id) =>
    snapshotQuery.getAwarenessThreadById
      ? snapshotQuery.getAwarenessThreadById(id)
      : snapshotQuery.getThreadShellById(id).pipe(Effect.map((thread) => ({ thread, run: null }))),
  );
  const read = Effect.fn("AgentAwarenessRelay.read")(function* (threadId: ThreadId) {
    const { row, child, routed, refresh } = yield* waits.read(threadId);
    const { thread, run, waitId = null } = row;
    const shell = Option.getOrNull(thread);
    const own = shell && threadRequestPhase(shell);
    const childWait = own ? null : child;
    const sideChat = !!shell?.sideChatOf;
    // A missing or inaccessible parent leaves an actionable wait on its
    // own thread. An independent turn in a former child is a normal turn.
    const hidden =
      routed || row.coordinatorQuestion === true || (!own && row.localTask === true && !childWait);
    const project = Option.isSome(thread)
      ? yield* snapshotQuery.getProjectShellById(thread.value.projectId)
      : Option.none<OrchestrationProjectShell>();
    const snapshot = resolveAgentAwarenessRelayPublishSnapshot({
      run,
      childWait,
      environmentId,
      threadId,
      thread,
      project,
    });
    const completedAt = run?.completedAt ?? shell?.latestTurn?.completedAt ?? null;
    const resultOnly = sideChat && !own && !childWait;
    const resumed =
      resultOnly && (snapshot.state?.phase === "running" || snapshot.state?.phase === "starting");
    const state = hidden || resumed ? null : snapshot.state;
    const settled =
      !hidden && state === null && shell?.settledOverride === "settled"
        ? resolveAgentAwarenessRelayPublishSnapshot({
            run,
            environmentId,
            threadId,
            thread: Option.some({ ...shell, settledOverride: null }),
            project,
          }).state
        : null;
    const runKey = run?.runId ?? shell?.latestTurn?.turnId;
    const requestId =
      childWait?.request ??
      waitId ??
      shell?.backgroundTasks?.findLast((task) => task.wait === "input")?.activityId ??
      null;
    const result = state?.phase === "completed" || state?.phase === "failed";
    const key = result
      ? runKey
      : state?.phase === "waiting_for_input" || state?.phase === "waiting_for_approval"
        ? requestId
        : null;
    return {
      state,
      completedAt,
      waitId: requestId,
      refresh,
      hiddenChild: hidden || resultOnly,
      resumed,
      childRequest: !!childWait,
      resultKey: completedAt ? (runKey ?? completedAt) : null,
      identity: agentAwarenessPublishIdentity(state, key),
      settledResult:
        settled?.phase === "completed"
          ? { state: settled, identity: agentAwarenessPublishIdentity(settled, runKey) }
          : null,
    };
  });

  const send = Effect.fn("AgentAwarenessRelay.send")(function* (
    link: ActivityLink,
    threadId: ThreadId,
    state: RelayAgentActivityState | null,
  ) {
    const relayClient = yield* HttpApiClient.make(RelayApi, {
      baseUrl: link.url,
      transformClient: relayEnvironmentClient(link.environmentCredential),
    }).pipe(Effect.provide(FetchHttpClient.layer));
    const proof = yield* makePublishProof({
      privateKey: cloudLinkKeyPair.privateKey,
      relayIssuer: link.issuer,
      environmentId,
      threadId,
      state,
      jti: yield* crypto.randomUUIDv4,
    });
    const response = yield* relayClient.server.publishAgentActivity({
      params: { environmentId, threadId },
      payload: { state, proof },
    });
    yield* Effect.logDebug("Agent activity publish completed", {
      threadId,
      ok: response.ok,
      deliveries: deliveryStats(response.deliveries),
    });
  }, withRelayClientTracing);
  const delivery = yield* makeActivityDelivery({ secrets, active, read, send, reset: waits.clear });
  const publishThread = (id: ThreadId) => delivery.publish(id);
  const start: AgentAwarenessRelay["Service"]["start"] = Effect.fn("AgentAwarenessRelay.start")(
    function* () {
      yield* forkParked(delivery.watch);
      yield* forkParked(
        Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
          const threadId = eventThreadId(event);
          if (threadId === null) {
            return Effect.logDebug("agent activity publishing ignored event without thread id", {
              eventType: event.type,
            });
          }
          if (!shouldPublishAgentAwarenessEvent(event)) {
            return Effect.logDebug(
              "agent activity publishing ignored event without activity changes",
              {
                eventType: event.type,
                threadId,
              },
            );
          }
          return Effect.logDebug("agent activity publishing queued thread publish", {
            eventType: event.type,
            threadId,
          }).pipe(Effect.andThen(delivery.enqueue(threadId)));
        }),
      );
    },
  );

  return {
    ...AgentAwarenessRelay.of({ publishThread, start, requestCatchUp: delivery.requestCatchUp }),
    drain: delivery.drain,
    catchUp: delivery.requestCatchUp().pipe(Effect.andThen(delivery.drain)),
  };
});

export const layer = Layer.effect(AgentAwarenessRelay, make);
