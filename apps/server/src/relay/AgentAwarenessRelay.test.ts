import { snapshotOnlyReplay } from "../../test/snapshotOnlyReplay.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import type {
  EnvironmentId,
  ExecutionEnvironmentDescriptor,
  OrchestrationEvent,
  OrchestrationProjectShell,
  OrchestrationShellSnapshot,
  OrchestrationThreadShell,
  ProjectId,
  ThreadId,
  TurnId,
} from "@notcodex/contracts";
import type {
  RelayAgentActivityPublishProofPayload,
  RelayAgentActivityState,
} from "@notcodex/contracts/relay";
import { CommandId, ProviderInstanceId } from "@notcodex/contracts";
import { RelayClientTracer } from "@notcodex/shared/relayTracing";
import { RELAY_ACTIVITY_PUBLISH_TYP, verifyRelayJwt } from "@notcodex/shared/relayJwt";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";
import type { AgentAwarenessRun } from "@notcodex/shared/agentAwareness";
import * as Tracer from "effect/Tracer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  ACTIVITY_LINK_ID,
  PENDING_ACTIVITY,
  RELAY_URL_SECRET,
  PUBLISH_AGENT_ACTIVITY_SECRET,
} from "../cloud/config.ts";
import type { AwarenessThread } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as AgentAwarenessRelay from "./AgentAwarenessRelay.ts";

const state: RelayAgentActivityState = {
  environmentId: "env" as RelayAgentActivityState["environmentId"],
  threadId: "thread" as RelayAgentActivityState["threadId"],
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "gpt-5.4",
  phase: "running",
  headline: "Running",
  updatedAt: "2026-05-25T00:00:00.000Z",
  deepLink: "/threads/env/thread",
};

const encodeSecret = (value: string): Uint8Array => new TextEncoder().encode(value);

function makeMemorySecretStore() {
  const values = new Map<string, Uint8Array>();
  const reads: string[] = [];
  const store = {
    get: ((name) =>
      Effect.sync(() => {
        reads.push(name);
        const value = values.get(name);
        return value === undefined ? Option.none() : Option.some(Uint8Array.from(value));
      })) satisfies ServerSecretStore.ServerSecretStore["Service"]["get"],
    set: ((name, value) =>
      Effect.sync(() => {
        values.set(name, Uint8Array.from(value));
      })) satisfies ServerSecretStore.ServerSecretStore["Service"]["set"],
    create: ((name, value) =>
      Effect.sync(() => {
        values.set(name, Uint8Array.from(value));
      })) satisfies ServerSecretStore.ServerSecretStore["Service"]["create"],
    getOrCreateRandom: ((name, bytes) =>
      Effect.sync(() => {
        const existing = values.get(name);
        if (existing) {
          return existing;
        }
        const generated = new Uint8Array(bytes);
        values.set(name, generated);
        return generated;
      })) satisfies ServerSecretStore.ServerSecretStore["Service"]["getOrCreateRandom"],
    remove: ((name) =>
      Effect.sync(() => {
        values.delete(name);
      })) satisfies ServerSecretStore.ServerSecretStore["Service"]["remove"],
  } satisfies ServerSecretStore.ServerSecretStore["Service"];
  return {
    store,
    reads,
    setString: (name: string, value: string) => store.set(name, encodeSecret(value)),
  };
}

describe.sequential("signRelayAgentActivityPublishProof", () => {
  it("distinguishes pending link credentials from disabled publication", () => {
    expect(
      AgentAwarenessRelay.resolveAgentActivityPublishingStartupState({
        relayConfigured: false,
        publishEnabled: false,
      }),
    ).toBe("waiting-for-link");
    expect(
      AgentAwarenessRelay.resolveAgentActivityPublishingStartupState({
        relayConfigured: true,
        publishEnabled: false,
      }),
    ).toBe("disabled");
    expect(
      AgentAwarenessRelay.resolveAgentActivityPublishingStartupState({
        relayConfigured: true,
        publishEnabled: true,
      }),
    ).toBe("enabled");
  });

  it("derives the thread id from the aggregate id for thread events without payload thread ids", () => {
    const threadId = "thread-aggregate-1" as ThreadId;
    const now = "2026-05-25T00:00:00.000Z";
    const event = {
      type: "thread.activity-appended",
      sequence: 1,
      eventId: "evt-aggregate-1",
      commandId: CommandId.make("cmd-1"),
      aggregateKind: "thread",
      aggregateId: threadId,
      actor: { kind: "server" },
      payload: {},
      occurredAt: now,
    } as unknown as OrchestrationEvent;

    expect(AgentAwarenessRelay.eventThreadId(event)).toBe(threadId);
  });

  it("refreshes waits and settlement without replaying a dismissed completion", () => {
    const publish = (type: string, kind?: string) =>
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        aggregateKind: "thread",
        type,
        payload: { activity: { kind } },
      } as unknown as OrchestrationEvent);
    for (const kind of ["task.started", "task.updated", "task.completed"])
      expect(publish("thread.activity-appended", kind)).toBe(true);
    expect(publish("thread.settled")).toBe(true);
    for (const type of ["thread.unsettled", "thread.snoozed", "thread.unsnoozed"])
      expect(publish(type)).toBe(false);
  });
  it("does not publish start intents, streaming content, or non-awareness activity events", () => {
    const now = "2026-05-25T00:00:00.000Z";
    const base = {
      sequence: 1,
      eventId: "evt-1",
      commandId: CommandId.make("cmd-1"),
      aggregateKind: "thread",
      aggregateId: "thread-1" as ThreadId,
      occurredAt: now,
    };

    expect(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        ...base,
        type: "thread.message-sent",
        payload: {
          threadId: "thread-1" as ThreadId,
          streaming: true,
        },
      } as unknown as OrchestrationEvent),
    ).toBe(false);
    expect(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        ...base,
        type: "thread.activity-appended",
        payload: {
          threadId: "thread-1" as ThreadId,
          activity: {
            kind: "task.progress",
          },
        },
      } as unknown as OrchestrationEvent),
    ).toBe(false);
    expect(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        ...base,
        type: "thread.activity-appended",
        payload: {
          threadId: "thread-1" as ThreadId,
          activity: {
            kind: "approval.requested",
          },
        },
      } as unknown as OrchestrationEvent),
    ).toBe(true);
    expect(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        ...base,
        type: "thread.message-sent",
        payload: {
          threadId: "thread-1" as ThreadId,
          streaming: false,
        },
      } as unknown as OrchestrationEvent),
    ).toBe(false);
    expect(
      AgentAwarenessRelay.shouldPublishAgentAwarenessEvent({
        ...base,
        type: "thread.turn-start-requested",
        payload: {
          threadId: "thread-1" as ThreadId,
        },
      } as unknown as OrchestrationEvent),
    ).toBe(false);
  });

  it("deduplicates awareness state updates whose only change is their event timestamp", () => {
    expect(AgentAwarenessRelay.agentAwarenessPublishIdentity(state)).toBe(
      AgentAwarenessRelay.agentAwarenessPublishIdentity({
        ...state,
        updatedAt: "2026-05-25T00:10:00.000Z",
      }),
    );
    expect(AgentAwarenessRelay.agentAwarenessPublishIdentity(state)).not.toBe(
      AgentAwarenessRelay.agentAwarenessPublishIdentity({
        ...state,
        phase: "completed",
        headline: "Agent finished",
      }),
    );
  });

  it("requires an explicit opt-in before publishing agent activity", () => {
    expect(AgentAwarenessRelay.isAgentActivityPublishingEnabled(null)).toBe(false);
    expect(AgentAwarenessRelay.isAgentActivityPublishingEnabled("false")).toBe(false);
    expect(AgentAwarenessRelay.isAgentActivityPublishingEnabled("true")).toBe(true);
  });

  it("redacts failed activity details and caps other relay detail", () => {
    expect(
      AgentAwarenessRelay.sanitizeRelayAgentActivityState({
        ...state,
        phase: "failed",
        detail: "Provider process exited with secret token.",
      }),
    ).toMatchObject({
      phase: "failed",
      detail: "The agent run failed.",
    });
    expect(
      AgentAwarenessRelay.sanitizeRelayAgentActivityState({
        ...state,
        detail: "x".repeat(200),
      })?.detail,
    ).toHaveLength(160);
  });

  it("resolves a null publish state when a thread or project snapshot disappeared", () => {
    const environmentId = "env-1" as EnvironmentId;
    const threadId = "thread-1" as ThreadId;
    const thread = {
      id: threadId,
      projectId: "project-1" as ProjectId,
      title: "Deleted thread",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      session: null,
      latestTurn: null,
      updatedAt: "2026-05-25T00:00:00.000Z",
      hasPendingApprovals: false,
      hasPendingUserInput: false,
    } as OrchestrationThreadShell;

    expect(
      AgentAwarenessRelay.resolveAgentAwarenessRelayPublishSnapshot({
        environmentId,
        threadId,
        thread: Option.none(),
        project: Option.none(),
      }),
    ).toEqual({
      projectId: null,
      state: null,
      reason: "thread-not-found",
    });

    expect(
      AgentAwarenessRelay.resolveAgentAwarenessRelayPublishSnapshot({
        environmentId,
        threadId,
        thread: Option.some(thread),
        project: Option.none(),
      }),
    ).toEqual({
      projectId: "project-1",
      state: null,
      reason: "project-not-found",
    });
  });

  it("selects only active shell snapshot threads for startup catch-up", () => {
    const now = "2026-05-25T00:00:00.000Z";
    const environmentId = "env-1" as EnvironmentId;
    const projectId = "project-1" as ProjectId;
    const activeThreadId = "thread-active" as ThreadId;
    const idleThreadId = "thread-idle" as ThreadId;

    const baseThread = {
      projectId,
      title: "Run remote agent",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      session: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    } satisfies Omit<OrchestrationThreadShell, "id">;

    expect(
      AgentAwarenessRelay.resolveAgentAwarenessRelayActiveThreadIds({
        environmentId,
        projects: [
          {
            id: projectId,
            title: "Not Codex",
          },
        ],
        threads: [
          {
            ...baseThread,
            id: activeThreadId,
            latestTurn: {
              turnId: "turn-1" as TurnId,
              state: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              assistantMessageId: null,
            },
          },
          {
            ...baseThread,
            id: idleThreadId,
          },
          {
            ...baseThread,
            id: "thread-missing-project" as ThreadId,
            projectId: "missing-project" as ProjectId,
            latestTurn: {
              turnId: "turn-2" as TurnId,
              state: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              assistantMessageId: null,
            },
          },
        ],
      }),
    ).toEqual([activeThreadId]);
  });

  it("signs the activity publish JWT and rejects tampering", async () => {
    const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
      privateKeyEncoding: { format: "pem", type: "pkcs8" },
      publicKeyEncoding: { format: "pem", type: "spki" },
    });
    const payload = {
      iss: "notcodex-env:env",
      aud: "https://relay.example.test",
      sub: "env",
      jti: "nonce-1",
      iat: 100,
      exp: 200,
      environmentId: state.environmentId,
      threadId: state.threadId,
      state,
    } satisfies RelayAgentActivityPublishProofPayload;
    const proof = await Effect.runPromise(
      AgentAwarenessRelay.signRelayAgentActivityPublishProof({
        privateKey: keyPair.privateKey,
        payload,
      }),
    );

    await expect(
      Effect.runPromise(
        verifyRelayJwt({
          publicKey: keyPair.publicKey,
          token: proof,
          typ: RELAY_ACTIVITY_PUBLISH_TYP,
          issuer: "notcodex-env:env",
          audience: "https://relay.example.test",
          nowEpochSeconds: 150,
        }),
      ),
    ).resolves.toMatchObject({ jti: "nonce-1", state });
    await expect(
      Effect.runPromise(
        verifyRelayJwt({
          publicKey: keyPair.publicKey,
          token: (() => {
            const [header, body, signature = ""] = proof.split(".");
            const corruptedSignature = `${signature.startsWith("a") ? "b" : "a"}${signature.slice(1)}`;
            return `${header}.${body}.${corruptedSignature}`;
          })(),
          typ: RELAY_ACTIVITY_PUBLISH_TYP,
          issuer: "notcodex-env:env",
          audience: "https://relay.example.test",
          nowEpochSeconds: 150,
        }),
      ),
    ).rejects.toBeDefined();
  });

  it.effect("keeps the orchestration listener armed until relay config is installed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<OrchestrationEvent>();
        const threadShellRequested = yield* Deferred.make<void>();
        const secrets = makeMemorySecretStore();
        const now = "2026-05-25T00:00:00.000Z";
        const projectId = "project-1" as ProjectId;
        const threadId = "thread-1" as ThreadId;
        const environmentId = "env-1" as EnvironmentId;

        const project = {
          id: projectId,
          title: "Not Codex",
          workspaceRoot: "/workspace",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        } satisfies OrchestrationProjectShell;

        const thread = {
          id: threadId,
          projectId,
          title: "Run remote agent",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          latestTurn: {
            turnId: "turn-1" as TurnId,
            state: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            assistantMessageId: null,
          },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          session: {
            threadId,
            status: "running",
            providerName: "Codex",
            runtimeMode: "full-access",
            activeTurnId: "turn-1" as TurnId,
            lastError: null,
            updatedAt: now,
          },
          latestUserMessageAt: now,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        } satisfies OrchestrationThreadShell;

        const orchestrationEngine = {
          ...snapshotOnlyReplay,
          readEvents: () => Stream.empty,
          dispatch: () => Effect.succeed({ sequence: 1 }),
          streamDomainEvents: Stream.fromQueue(events),
          replayCommand: () => Effect.succeed(undefined),
          subscribeDomainEvents: Effect.succeed(Stream.fromQueue(events)),
          latestSequence: Effect.succeed(0),
        } satisfies OrchestrationEngineShape;

        const snapshotQuery = {
          getShellSnapshot: () =>
            Effect.succeed({
              snapshotSequence: 1,
              projects: [project],
              threads: [thread],
              updatedAt: now,
            } satisfies OrchestrationShellSnapshot),
          getThreadShellById: () =>
            Deferred.succeed(threadShellRequested, undefined).pipe(
              Effect.ignore,
              Effect.as(Option.some(thread)),
            ),
          getProjectShellById: () => Effect.succeed(Option.some(project)),
        } as unknown as ProjectionSnapshotQueryShape;

        const descriptor = {
          environmentId,
          label: "Test Desktop",
          platform: {
            os: "darwin",
            arch: "arm64",
          },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
          },
        } satisfies ExecutionEnvironmentDescriptor;

        const layer = Layer.mergeAll(
          Layer.succeed(ServerSecretStore.ServerSecretStore, secrets.store),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(environmentId),
            getDescriptor: Effect.succeed(descriptor),
          }),
          Layer.succeed(OrchestrationEngineService, orchestrationEngine),
          Layer.succeed(ProjectionSnapshotQuery, snapshotQuery),
        );

        yield* Effect.gen(function* () {
          const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
          yield* relay.start();
          yield* secrets.setString(RELAY_URL_SECRET, "http://127.0.0.1:1");
          yield* secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "relay-credential");
          yield* secrets.setString(PUBLISH_AGENT_ACTIVITY_SECRET, "true");
          yield* Queue.offer(events, {
            type: "thread.activity-appended",
            sequence: 1,
            eventId: "evt-1",
            commandId: CommandId.make("cmd-1"),
            aggregateKind: "thread",
            aggregateId: threadId,
            actor: { kind: "server" },
            payload: {
              threadId,
              activity: {
                kind: "approval.requested",
              },
            },
            occurredAt: now,
          } as unknown as OrchestrationEvent);

          yield* Deferred.await(threadShellRequested).pipe(Effect.timeout("2 seconds"));
        }).pipe(
          Effect.provide(
            AgentAwarenessRelay.layer.pipe(
              Layer.provide(layer),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        );
      }),
    ),
  );

  const fixture = Effect.gen(function* () {
    const secrets = makeMemorySecretStore();
    yield* secrets.setString(RELAY_URL_SECRET, "https://transport.example.test");
    yield* secrets.setString(RELAY_ISSUER_SECRET, "https://issuer.example.test");
    yield* secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "relay-credential");
    yield* secrets.setString(PUBLISH_AGENT_ACTIVITY_SECRET, "true");
    const environmentId = "env" as EnvironmentId;
    const id = "child" as ThreadId;
    const projectId = "project" as ProjectId;
    const updatedAt = "2026-05-25T00:00:00.000Z";
    const thread: OrchestrationThreadShell = {
      id,
      projectId,
      title: "Child",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      session: null,
      createdAt: updatedAt,
      updatedAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    };
    let run: AgentAwarenessRun = {
      status: "running",
      delegated: true,
      stopRequested: false,
      monitoring: false,
    };
    let approval = false;
    let missing = false;
    let settled = false;
    let projectTitle = "Project";
    let waitId = "first";
    let time = updatedAt;

    const sent: (RelayAgentActivityState | null)[] = [];
    const replies: Array<() => Response | Promise<Response>> = [];
    const alternate = "sibling" as ThreadId;
    const requests: (string | null)[] = [];
    const transport = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = (await new Response(init?.body).json()) as {
        state: RelayAgentActivityState | null;
      };
      requests.push(body.state?.phase ?? null);
      sent.push(body.state);
      return replies.shift()?.() ?? Response.json({ ok: true, deliveries: [] });
    }) as typeof fetch;
    const snapshots: string[] = [];
    const rows = new Map<ThreadId, AwarenessThread>();
    const parent = "parent" as ThreadId;
    const project = {
      id: projectId,
      title: "Project",
      workspaceRoot: "/repo",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: updatedAt,
      updatedAt,
    } satisfies OrchestrationProjectShell;
    const put = (
      selectedId: ThreadId,
      shell: Partial<OrchestrationThreadShell>,
      fields: Partial<AwarenessThread> = {},
    ) => {
      rows.set(selectedId, {
        thread: Option.some({ ...thread, id: selectedId, ...shell }),
        run: { ...run, delegated: false },
        ...fields,
      });
    };
    const layer = Layer.mergeAll(
      Layer.succeed(ServerSecretStore.ServerSecretStore, secrets.store),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(environmentId),
      }),
      Layer.mock(OrchestrationEngineService)({ streamDomainEvents: Stream.empty }),
      Layer.mock(ProjectionSnapshotQuery)({
        getAwarenessThreadIds: (after) =>
          Effect.sync(() => {
            snapshots.push(after);
            // The projection lists actionable waits before live parents.
            const waiting = (id: ThreadId) => !!rows.get(id)?.waitId;
            return [...rows.keys()].sort((a, b) => Number(waiting(b)) - Number(waiting(a)));
          }),
        getShellSnapshot: () =>
          Effect.succeed({
            snapshotSequence: 1,
            projects: [project],
            threads: [...rows.values()].flatMap((row) =>
              Option.isSome(row.thread) ? [row.thread.value] : [],
            ),
            updatedAt,
          }),
        getAwarenessThreadById: (selectedId) =>
          Effect.succeed(
            rows.get(selectedId) ?? {
              thread: missing
                ? Option.none()
                : Option.some({
                    ...thread,
                    id: selectedId,
                    updatedAt: time,
                    hasPendingApprovals: approval,
                    settledOverride: settled ? ("settled" as const) : null,
                  }),
              waitId: approval ? waitId : null,
              run,
            },
          ),
        getProjectShellById: () =>
          Effect.succeed(
            Option.some({
              id: projectId,
              title: projectTitle,
              workspaceRoot: "/repo",
              repositoryIdentity: null,
              defaultModelSelection: null,
              scripts: [],
              createdAt: updatedAt,
              updatedAt,
            }),
          ),
      }),
      NodeServices.layer,
    );

    const make = AgentAwarenessRelay.make.pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, transport),
      Effect.provideService(RelayClientTracer, Option.none()),
    );
    return {
      secrets,
      make,
      id,
      alternate,
      parent,
      put,
      rows,
      snapshots,
      requests,
      replies,
      sent,
      setRun: (change: Partial<AgentAwarenessRun>) => {
        run = { ...run, ...change };
      },
      setApproval: (value: boolean, request = "first") => {
        approval = value;
        waitId = request;
      },
      update: (title: string, updated: string) => {
        projectTitle = title;
        time = updated;
      },
      settle: () => {
        settled = true;
      },
      remove: () => {
        missing = true;
      },
    };
  });

  it.effect("clears a finished linked activity and alerts again for independent work", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { make, id, requests, setRun, setApproval } = yield* fixture;
        const relay = yield* make;
        const publish = () => relay.publishThread(id);
        yield* publish();
        setApproval(true);
        yield* publish();
        setApproval(false);
        setRun({ status: "completed" });
        yield* publish();
        expect(requests).toEqual(["running", "waiting_for_approval"]);
        yield* TestClock.adjust("6 seconds");
        yield* relay.drain;
        setRun({ status: "failed" });
        yield* publish();
        expect(requests).toEqual(["running", "waiting_for_approval", null]);
        setRun({ status: "running", delegated: false });
        yield* publish();
        setRun({ status: "completed" });
        yield* publish();
        yield* TestClock.adjust("6 seconds");
        yield* relay.drain;
        yield* publish();
        expect(requests).toEqual(["running", "waiting_for_approval", null, "running", "completed"]);
      }),
    ),
  );

  it.effect("retries after the fast budget and re-reads the projection before each attempt", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        for (let i = 0; i < 6; i++)
          h.replies.push(() => {
            throw new Error("offline");
          });
        yield* relay.publishThread(h.id);
        for (const seconds of [1, 2, 4, 8, 16]) {
          yield* TestClock.adjust(seconds * 1000);
          yield* relay.drain;
        }
        expect(h.sent).toHaveLength(6);
        h.setApproval(true);
        yield* TestClock.adjust(59999);
        yield* relay.drain;
        expect(h.sent).toHaveLength(6);
        yield* TestClock.adjust(1);
        yield* relay.drain;
        expect(h.requests.at(-1)).toBe("waiting_for_approval");
        yield* TestClock.adjust(60000);
        yield* relay.drain;
        expect(h.sent).toHaveLength(7);
      }),
    ),
  );

  it.effect("honors a relay pause for all threads and publishes the latest run on resume", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        h.setRun({ delegated: false, runId: "first" });
        yield* relay.publishThread(h.id);
        h.setRun({ status: "completed" });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        h.replies.push(() =>
          Response.json(
            {
              _tag: "RelayAgentActivityPublishRateLimitedError",
              code: "agent_activity_publish_rate_limited",
              traceId: "trace",
              retryAfterSeconds: 30,
            },
            { status: 429 },
          ),
        );
        h.setRun({ status: "running", runId: "second" });
        yield* relay.publishThread(h.id);
        yield* relay.publishThread(h.alternate);
        h.setRun({ status: "completed", completedAt: "2026-05-25T00:00:05.000Z" });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(29999);
        yield* relay.drain;
        expect(h.requests).toEqual(["running", "completed", "running"]);
        yield* TestClock.adjust(1);
        yield* relay.drain;
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        expect(h.requests).toEqual(["running", "completed", "running", "completed", "completed"]);
        expect(
          h.sent
            .slice(-2)
            .map((row) => row?.threadId)
            .sort(),
        ).toEqual([h.id, h.alternate]);
      }),
    ),
  );

  it.effect("stops on a revoked credential and accepts its replacement", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        h.replies.push(() =>
          Response.json(
            {
              _tag: "RelayAuthInvalidError",
              code: "auth_invalid",
              reason: "not_authorized",
              traceId: "trace",
            },
            { status: 401 },
          ),
        );
        yield* relay.publishThread(h.id);
        yield* relay.publishThread(h.alternate);
        yield* TestClock.adjust(60000);
        yield* relay.drain;
        expect(h.requests).toEqual(["running"]);
        yield* h.secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "renewed");
        yield* relay.publishThread(h.alternate);
        expect(h.requests).toEqual(["running", "running"]);
      }),
    ),
  );

  it.effect("does not renew an active thread early when its event beats the first snapshot", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        h.put(h.id, {});
        const relay = yield* h.make;
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(1000);
        yield* relay.catchUp;
        expect(h.requests).toEqual(["running"]);
        yield* TestClock.adjust(239000);
        yield* relay.catchUp;
        expect(h.requests).toEqual(["running", "running"]);
      }),
    ),
  );

  it.effect("renews live work and retains the original wait time through a project rename", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        yield* relay.catchUp;
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(240000);
        yield* relay.catchUp;
        h.setApproval(true);
        yield* relay.publishThread(h.id);
        h.update("Renamed", "2026-05-25T00:02:00.000Z");
        yield* TestClock.adjust(240000);
        yield* relay.catchUp;
        expect(h.requests).toEqual([
          "running",
          "running",
          "waiting_for_approval",
          "waiting_for_approval",
        ]);
        expect(h.sent.at(-1)?.projectTitle).toBe("Renamed");
        expect(h.sent[1]?.updatedAt).toBe("1970-01-01T00:04:00.000Z");
        expect(h.sent.at(-1)?.updatedAt).toBe(h.sent.at(-2)?.updatedAt);
        h.setApproval(true, "replacement");
        yield* relay.publishThread(h.id);
        expect(h.sent).toHaveLength(5);
        expect(h.sent.at(-1)?.updatedAt).toBe("2026-05-25T00:02:00.000Z");
      }),
    ),
  );

  for (const final of ["completed", "failed", "deleted", "relinked"] as const) {
    it.effect("recovers pending activity across restart for " + final, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture;
          const pending = h.secrets.store.get(PENDING_ACTIVITY);
          yield* Effect.scoped(
            Effect.gen(function* () {
              const first = yield* h.make;
              yield* first.publishThread(h.id);
              if (final === "deleted" || final === "relinked") h.remove();
              else h.setRun({ delegated: false, status: final });
              if (final === "failed")
                h.replies.push(() => {
                  throw new Error("offline");
                });
              yield* first.publishThread(h.id);
              expect(Option.isSome(yield* pending)).toBe(true);
            }),
          );
          if (final === "relinked") yield* h.secrets.setString(ACTIVITY_LINK_ID, "other-link");
          const restarted = yield* h.make;
          yield* restarted.catchUp;
          yield* TestClock.adjust(5500);
          yield* restarted.drain;
          if (final === "relinked") {
            expect(h.requests).toEqual(["running"]);
            return;
          }
          expect(h.requests).toEqual(
            final === "failed"
              ? ["running", "failed", "failed"]
              : ["running", final === "deleted" ? null : "completed"],
          );
          expect(Option.isNone(yield* pending)).toBe(true);
        }),
      ),
    );
  }

  it.effect("does not replay an old result or a completion superseded by a continuation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        h.setRun({
          status: "completed",
          delegated: false,
          completedAt: "1970-01-01T00:00:00.000Z",
        });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5100);
        yield* relay.drain;
        expect(h.requests).toEqual([]);
        h.setRun({ status: "running" });
        yield* relay.publishThread(h.id);
        h.setRun({ status: "completed" });
        yield* relay.publishThread(h.id);
        h.setRun({ status: "running", runId: "later" });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5500);
        yield* relay.drain;
        expect(h.requests).toEqual(["running"]);
        expect(Option.isNone(yield* h.secrets.store.get(PENDING_ACTIVITY))).toBe(true);
      }),
    ),
  );

  it.effect("recovers the removal after a thread settles during its completion hold", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const pending = h.secrets.store.get(PENDING_ACTIVITY);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const relay = yield* h.make;
            yield* relay.publishThread(h.id);
            h.setRun({ status: "completed", delegated: false, runId: "original" });
            yield* relay.publishThread(h.id);
            h.settle();
            yield* relay.publishThread(h.id);
            yield* TestClock.adjust(5000);
            yield* relay.drain;
            expect(h.requests).toEqual(["running", "completed"]);
            expect(Option.isSome(yield* pending)).toBe(true);
          }),
        );
        const restart = yield* h.make;
        yield* restart.catchUp;
        yield* TestClock.adjust(5000);
        yield* restart.drain;
        expect(h.requests).toEqual(["running", "completed", null]);
        expect(Option.isNone(yield* pending)).toBe(true);
      }),
    ),
  );

  it.effect("repairs the live row if the relay accepted a result but lost its response", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        yield* relay.publishThread(h.id);
        h.setRun({ delegated: false, status: "failed" });
        h.replies.push(() => {
          throw new Error("response lost");
        });
        yield* relay.publishThread(h.id);
        h.setRun({ status: "running" });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(1100);
        yield* relay.drain;
        expect(h.requests).toEqual(["running", "failed", "running"]);
        expect(Option.isNone(yield* h.secrets.store.get(PENDING_ACTIVITY))).toBe(true);
      }),
    ),
  );

  it.effect("drops a scheduled removal if the same account makes a new link", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        yield* relay.publishThread(h.id);
        h.remove();
        yield* relay.publishThread(h.id);
        yield* h.secrets.setString(ACTIVITY_LINK_ID, "relinked");
        yield* h.secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "replacement");
        yield* TestClock.adjust(5500);
        yield* relay.drain;
        expect(h.requests).toEqual(["running"]);
      }),
    ),
  );

  it.effect("bounds a hung request and drains the next thread before retrying", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        const started = Promise.withResolvers<void>();
        h.replies.push(() => {
          started.resolve();
          return new Promise<Response>(() => {});
        });
        yield* relay.publishThread(h.id).pipe(Effect.forkScoped);
        yield* Effect.promise(() => started.promise);
        yield* relay.publishThread(h.alternate).pipe(Effect.forkScoped);
        yield* TestClock.adjust(10000);
        yield* relay.drain;
        expect(h.sent.map((row) => row?.threadId)).toEqual([h.id, h.alternate]);
        yield* TestClock.adjust(1000);
        yield* relay.drain;
        expect(h.sent.map((row) => row?.threadId)).toEqual([h.id, h.alternate, h.id]);
      }),
    ),
  );

  it.effect(
    "opens the requesting child from the parent and restores the older sibling without changing its time",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture;
          const relay = yield* h.make;
          const older = "2026-05-25T00:01:00.000Z";
          const newer = "2026-05-25T00:02:00.000Z";
          h.put(h.parent, { title: "Parent", settledOverride: "settled" });
          h.put(
            h.id,
            { hasPendingApprovals: true },
            { ancestors: [h.parent], waitId: "same", waitAt: older, localTask: true },
          );
          yield* relay.publishThread(h.id);
          expect(h.sent).toHaveLength(1);
          expect(h.sent[0]).toMatchObject({
            threadId: h.parent,
            threadTitle: "Parent",
            phase: "waiting_for_approval",
            deepLink: "/threads/env/child",
            updatedAt: older,
          });
          h.put(
            h.alternate,
            { hasPendingUserInput: true },
            { ancestors: [h.id, h.parent], waitId: "same", waitAt: newer, localTask: true },
          );
          yield* relay.publishThread(h.alternate);
          expect(h.sent.at(-1)).toMatchObject({
            threadId: h.parent,
            phase: "waiting_for_input",
            deepLink: "/threads/env/sibling",
            updatedAt: newer,
          });
          h.put(h.parent, { title: "Parent", hasPendingUserInput: true }, { waitId: "personal" });
          yield* relay.publishThread(h.parent);
          expect(h.sent.at(-1)).toMatchObject({
            threadId: h.parent,
            phase: "waiting_for_input",
            deepLink: "/threads/env/parent",
          });
          h.put(h.parent, { title: "Parent" });
          h.put(h.alternate, {}, { localTask: true });
          yield* relay.publishThread(h.alternate);
          expect(h.sent.at(-1)).toEqual(h.sent[0]);
          h.put(h.id, {}, { localTask: true });
          yield* relay.publishThread(h.id);
          expect(h.requests).toEqual([
            "waiting_for_approval",
            "waiting_for_input",
            "waiting_for_input",
            "waiting_for_approval",
            "running",
          ]);
          expect(h.sent.every((row) => row?.threadId === h.parent)).toBe(true);
        }),
      ),
  );

  it.effect(
    "recovers child waits from the startup snapshot and checks them again on parent refresh",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture;
          h.put(h.parent, { title: "Parent" });
          h.put(
            h.id,
            { hasPendingUserInput: true },
            { localTask: true, ancestors: [h.parent], waitId: "ask" },
          );
          const relay = yield* h.make;
          yield* relay.catchUp;
          expect(h.requests).toEqual(["waiting_for_input"]);
          expect(h.sent[0]?.threadId).toBe(h.parent);
          h.put(
            h.id,
            { hasPendingUserInput: true },
            { localTask: true, coordinatorQuestion: true },
          );
          yield* relay.publishThread(h.parent);
          expect(h.requests).toEqual(["waiting_for_input", "running"]);
          yield* relay.publishThread(h.id);
          yield* TestClock.adjust(6000);
          yield* relay.drain;
          expect(h.requests).toEqual(["waiting_for_input", "running"]);
        }),
      ),
  );

  it.effect("returns the request to its child if the parent is no longer accessible", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        h.put(h.parent, {});
        h.put(
          h.id,
          { hasPendingApprovals: true },
          { localTask: true, ancestors: [h.parent], waitId: "ask" },
        );
        yield* relay.publishThread(h.id);
        h.put(h.parent, {}, { thread: Option.none() });
        h.put(
          h.id,
          { hasPendingApprovals: true },
          { localTask: true, ancestors: [], waitId: "ask" },
        );
        yield* relay.publishThread(h.parent);
        expect(h.sent.map((row) => row?.threadId)).toEqual([h.parent, h.id]);
        yield* TestClock.adjust(5500);
        yield* relay.drain;
        expect(h.requests).toEqual(["waiting_for_approval", "waiting_for_approval", null]);
      }),
    ),
  );

  it.effect("backs off without a link and resumes five-second checks when linked", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        yield* h.secrets.store.remove(RELAY_ENVIRONMENT_CREDENTIAL_SECRET);
        const relay = yield* h.make;
        // Ignore the one-time signing key lookup during relay construction.
        h.secrets.reads.length = 0;
        yield* relay.start();
        yield* TestClock.adjust(75000);
        yield* relay.drain;
        // Startup at 1s, then 6s, 16s and 36s. No other secrets are needed.
        expect(h.secrets.reads).toEqual(Array(4).fill(RELAY_ENVIRONMENT_CREDENTIAL_SECRET));
        expect(h.snapshots).toHaveLength(0);
        yield* TestClock.adjust(1000);
        yield* relay.drain;
        expect(h.secrets.reads).toHaveLength(5);
        yield* TestClock.adjust(59000);
        yield* relay.drain;
        expect(h.secrets.reads).toHaveLength(5);
        yield* TestClock.adjust(1000);
        yield* relay.drain;
        expect(h.secrets.reads).toHaveLength(6);
        yield* h.secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "new-link");
        yield* h.secrets.setString(PUBLISH_AGENT_ACTIVITY_SECRET, "false");
        yield* relay.requestCatchUp();
        yield* relay.drain;
        expect(h.secrets.reads.at(-1)).toBe(PUBLISH_AGENT_ACTIVITY_SECRET);
        yield* h.secrets.setString(PUBLISH_AGENT_ACTIVITY_SECRET, "true");
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        expect(h.snapshots).toHaveLength(1);
      }),
    ),
  );

  it.effect(
    "recovers side chat results after startup and same-link refresh without repeating a result",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture;
          const relay = yield* h.make;
          const finish = (
            id: ThreadId,
            runId: string,
            completedAt: string,
            status: "completed" | "failed",
          ) =>
            h.put(
              id,
              { sideChatOf: { threadId: h.parent, title: "Parent", turnId: null } },
              {
                run: {
                  runId,
                  completedAt,
                  status,
                  delegated: false,
                  monitoring: false,
                  stopRequested: false,
                },
              },
            );
          finish(h.id, "old", "1970-01-01T00:00:00.000Z", "completed");
          yield* TestClock.adjust(1000);
          finish(h.alternate, "first", "1970-01-01T00:00:00.500Z", "completed");
          yield* relay.catchUp;
          yield* TestClock.adjust(5000);
          yield* relay.drain;
          expect(h.requests).toEqual(["completed"]);
          expect(h.sent[0]?.threadId).toBe(h.alternate);
          finish(h.id, "second", "1970-01-01T00:00:05.000Z", "failed");
          yield* relay.requestCatchUp();
          yield* relay.drain;
          yield* relay.catchUp;
          yield* TestClock.adjust(6000);
          yield* relay.drain;
          expect(h.requests).toEqual(["completed", "failed"]);
          expect(h.sent[1]?.threadId).toBe(h.id);
          expect(h.snapshots).toEqual(Array(3).fill("1970-01-01T00:00:00.000Z"));
        }),
      ),
  );

  it.effect(
    "does not replay a side chat from a different link or publish a suppressed result",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* fixture;
          const relay = yield* h.make;
          yield* relay.catchUp;
          yield* TestClock.adjust(5000);
          const sideChatOf = { threadId: h.parent, title: "Parent", turnId: null };
          const run = {
            runId: "finished",
            status: "completed" as const,
            completedAt: "1970-01-01T00:00:01.000Z",
            delegated: false,
            stopRequested: false,
            monitoring: false,
          };
          h.put(h.id, { sideChatOf }, { run });
          yield* h.secrets.setString(ACTIVITY_LINK_ID, "new-link");
          yield* relay.catchUp;
          expect(h.snapshots.at(-1)).toBe("1970-01-01T00:00:05.000Z");
          yield* TestClock.adjust(1000);
          h.put(
            h.alternate,
            { settledOverride: "settled" },
            { run: { ...run, completedAt: "1970-01-01T00:00:06.000Z" } },
          );
          yield* relay.catchUp;
          yield* TestClock.adjust(6000);
          yield* relay.drain;
          expect(h.sent).toEqual([]);
          expect(Option.isNone(yield* h.secrets.store.get(PENDING_ACTIVITY))).toBe(true);
        }),
      ),
  );

  it.effect("announces each side chat result and clears the old row immediately on resume", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        h.put(h.parent, {});
        const sideChatOf = { threadId: h.parent, title: "Parent", turnId: null };
        h.put(h.id, { sideChatOf });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(6000);
        yield* relay.drain;
        expect(h.sent).toEqual([]);
        const finish = (runId: string) =>
          h.put(
            h.id,
            { sideChatOf },
            {
              run: {
                runId,
                delegated: false,
                status: "completed",
                monitoring: false,
                stopRequested: false,
                completedAt: "2026-05-25T00:01:00.000Z",
              },
            },
          );
        finish("held");
        yield* relay.publishThread(h.id);
        h.put(h.id, { sideChatOf });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5500);
        yield* relay.drain;
        expect(h.requests).toEqual([]);
        finish("first");
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        h.put(h.id, { sideChatOf });
        yield* relay.publishThread(h.id);
        expect(h.requests).toEqual(["completed", null]);
        finish("second");
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        expect(h.requests).toEqual(["completed", null, "completed"]);
        expect(h.sent[2]?.threadId).toBe(h.id);
      }),
    ),
  );

  it.effect("clears the wait without announcing a parent result that predates the request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture;
        const relay = yield* h.make;
        const done = {
          delegated: false,
          status: "completed" as const,
          monitoring: false,
          stopRequested: false,
          completedAt: "2026-05-25T00:00:00.000Z",
        };
        h.put(h.parent, {}, { run: done });
        h.put(
          h.id,
          { hasPendingApprovals: true },
          {
            ancestors: [h.parent],
            localTask: true,
            waitAt: "2026-05-25T00:01:00.000Z",
            waitId: "earlier",
          },
        );
        yield* relay.publishThread(h.id);
        h.put(h.id, {}, { localTask: true });
        yield* relay.publishThread(h.id);
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        yield* relay.publishThread(h.parent);
        expect(h.requests).toEqual(["waiting_for_approval", null]);
        h.put(
          h.parent,
          {},
          { run: { ...done, runId: "new", completedAt: "2026-05-25T00:02:00.000Z" } },
        );
        yield* relay.publishThread(h.parent);
        yield* TestClock.adjust(5000);
        yield* relay.drain;
        expect(h.requests).toEqual(["waiting_for_approval", null, "completed"]);
      }),
    ),
  );

  it.effect("publishes agent activity to the relay transport URL, not the relay issuer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Effect.context<never>();
        const runFork = Effect.runForkWith(context);
        const events = yield* Queue.unbounded<OrchestrationEvent>();
        const fetchSeen = yield* Deferred.make<URL>();
        const userSpans: Array<string> = [];
        const productSpans: Array<string> = [];
        const collectingTracer = (spans: Array<string>) =>
          Tracer.make({
            span: (options) => {
              const span = new Tracer.NativeSpan(options);
              const end = span.end.bind(span);
              span.end = (endTime, exit) => {
                end(endTime, exit);
                spans.push(span.name);
              };
              return span;
            },
          });
        const secrets = makeMemorySecretStore();
        const now = "2026-05-25T00:00:00.000Z";
        const projectId = "project-1" as ProjectId;
        const threadId = "thread-1" as ThreadId;
        const environmentId = "env-1" as EnvironmentId;

        const project = {
          id: projectId,
          title: "Not Codex",
          workspaceRoot: "/workspace",
          repositoryIdentity: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        } satisfies OrchestrationProjectShell;

        const thread = {
          id: threadId,
          projectId,
          title: "Run remote agent",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          latestTurn: {
            turnId: "turn-1" as TurnId,
            state: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            assistantMessageId: null,
          },
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          session: {
            threadId,
            status: "running",
            providerName: "Codex",
            runtimeMode: "full-access",
            activeTurnId: "turn-1" as TurnId,
            lastError: null,
            updatedAt: now,
          },
          latestUserMessageAt: now,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
        } satisfies OrchestrationThreadShell;

        const descriptor = {
          environmentId,
          label: "Test Desktop",
          platform: {
            os: "darwin",
            arch: "arm64",
          },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
          },
        } satisfies ExecutionEnvironmentDescriptor;

        const transport = ((input: Parameters<typeof fetch>[0]) => {
          const url = new URL(
            typeof input === "string" || input instanceof URL
              ? input
              : (input as unknown as { readonly url: string }).url,
          );
          runFork(Deferred.succeed(fetchSeen, url));
          return Promise.resolve(Response.json({ ok: true, deliveries: [] }));
        }) as unknown as typeof fetch;

        const layer = Layer.mergeAll(
          Layer.succeed(ServerSecretStore.ServerSecretStore, secrets.store),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(environmentId),
            getDescriptor: Effect.succeed(descriptor),
          }),
          Layer.succeed(OrchestrationEngineService, {
            ...snapshotOnlyReplay,
            readEvents: () => Stream.empty,
            dispatch: () => Effect.succeed({ sequence: 1 }),
            streamDomainEvents: Stream.fromQueue(events),
            replayCommand: () => Effect.succeed(undefined),
            subscribeDomainEvents: Effect.succeed(Stream.fromQueue(events)),
            latestSequence: Effect.succeed(0),
          } satisfies OrchestrationEngineShape),
          Layer.succeed(ProjectionSnapshotQuery, {
            getShellSnapshot: () =>
              Effect.succeed({
                snapshotSequence: 1,
                projects: [project],
                threads: [thread],
                updatedAt: now,
              } satisfies OrchestrationShellSnapshot),
            getThreadShellById: () => Effect.succeed(Option.some(thread)),
            getProjectShellById: () => Effect.succeed(Option.some(project)),
          } as unknown as ProjectionSnapshotQueryShape),
        );

        yield* Effect.gen(function* () {
          const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
          yield* secrets.setString(RELAY_URL_SECRET, "https://transport.example.test");
          yield* secrets.setString(RELAY_ISSUER_SECRET, "https://issuer.example.test");
          yield* secrets.setString(RELAY_ENVIRONMENT_CREDENTIAL_SECRET, "relay-credential");
          yield* secrets.setString(PUBLISH_AGENT_ACTIVITY_SECRET, "true");
          yield* relay.start();
          yield* Queue.offer(events, {
            type: "thread.activity-appended",
            sequence: 1,
            eventId: "evt-1",
            commandId: CommandId.make("cmd-1"),
            aggregateKind: "thread",
            aggregateId: threadId,
            actor: { kind: "server" },
            payload: {
              threadId,
              activity: {
                kind: "approval.requested",
              },
            },
            occurredAt: now,
          } as unknown as OrchestrationEvent);

          const url = yield* Deferred.await(fetchSeen).pipe(Effect.timeout("2 seconds"));
          expect(url.origin).toBe("https://transport.example.test");
          expect(productSpans).toContain("makePublishProof");
          expect(userSpans).not.toContain("makePublishProof");
        }).pipe(
          Effect.provide(
            AgentAwarenessRelay.layer.pipe(
              Layer.provide(layer),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
          Effect.provideService(FetchHttpClient.Fetch, transport),
          Effect.provideService(RelayClientTracer, Option.some(collectingTracer(productSpans))),
          Effect.withTracer(collectingTracer(userSpans)),
        );
      }),
    ),
  );
});
