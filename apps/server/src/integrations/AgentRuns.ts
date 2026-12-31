import {
  CommandId,
  MessageId,
  ThreadId,
  type ProjectId,
  type RunId,
} from "@notcodex/contracts/baseSchemas";
import type { ModelSelection } from "@notcodex/contracts/modelSelection";
import type { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@notcodex/contracts/orchestrationV2";
import type { RuntimeMode } from "@notcodex/contracts/providerPolicy";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@notcodex/provider-core/server/subagentProjection";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ServerActivation } from "../serverActivation.ts";

// A run can take hours. Each wait is short, so that a missed event only delays the answer.
const WAIT_SLICE = Duration.minutes(10);

export class AgentRunError extends Schema.TaggedError<AgentRunError>()("AgentRunError", {
  /** `unavailable`: the app could not start, follow or stop the agent. */
  outcome: Schema.Literals(["failed", "stopped", "timed-out", "unavailable"]),
  threadId: Schema.optional(ThreadId),
  /** What the agent's provider reported. */
  detail: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const detail = this.detail === undefined ? "" : `: ${this.detail}`;
    switch (this.outcome) {
      case "failed":
        return `The agent failed${detail}`;
      case "stopped":
        return `The agent was stopped before it finished${detail}`;
      case "timed-out":
        return "The agent did not finish in time.";
      case "unavailable":
        return `The agent could not be started or followed${detail}`;
    }
  }
}

export interface AgentRunRequest {
  /**
   * Names this piece of work. Starting the same key again returns the first run, also after a
   * server restart, so a step that was cut short never runs twice.
   */
  readonly key: string;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  /** Where the agent works. The folder of the project unless this is set. */
  readonly workspace?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
}

export interface AgentRunRef {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

export interface AgentRunResult {
  readonly reply: string;
  /** Null when the provider did not report its usage. */
  readonly tokens: number | null;
}

/** The only way an integration works with agents. Each agent run is an ordinary thread. */
export class AgentRuns extends Context.Service<
  AgentRuns,
  {
    readonly start: (request: AgentRunRequest) => Effect.Effect<AgentRunRef, AgentRunError>;
    /**
     * Waits for the reply. An approval or a question keeps the agent waiting for the person, until
     * `timeout`. The agent keeps running after a timeout: call `stop`.
     */
    readonly follow: (
      run: AgentRunRef,
      options: { readonly timeout: Duration.Duration },
    ) => Effect.Effect<AgentRunResult, AgentRunError>;
    /** Stops the thread's current work. Does nothing when it has ended. */
    readonly stop: (
      run: Pick<AgentRunRef, "threadId"> & Partial<AgentRunRef>,
      reason: string,
    ) => Effect.Effect<void, AgentRunError>;
  }
>()("notcodex/integrations/AgentRuns") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const activated = (yield* ServerActivation) ?? Effect.void;

  const unavailable = (threadId: ThreadId) =>
    Effect.mapError(
      (cause: unknown) => new AgentRunError({ outcome: "unavailable", threadId, cause }),
    );

  const start = Effect.fn("AgentRuns.start")(function* (request: AgentRunRequest) {
    const id = `integration-${request.key}`;
    const threadId = ThreadId.make(id);
    const messageId = MessageId.make(id);
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(id),
        threadId,
        projectId: request.projectId,
        title: request.title,
        titleRenamed: true,
        modelSelection: request.modelSelection,
        runtimeMode: request.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: request.workspace ?? { type: "root" },
        initialMessage: { messageId, text: request.prompt, attachments: [] },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(unavailable(threadId));
    const run = launched.projection.runs.find((candidate) => candidate.userMessageId === messageId);
    if (run === undefined) {
      return yield* new AgentRunError({ outcome: "unavailable", threadId });
    }
    return { projectId: request.projectId, threadId, runId: run.id };
  });

  const finished = Effect.fn("AgentRuns.finished")(function* ({
    projectId,
    threadId,
    runId,
  }: AgentRunRef) {
    // A restart can cut the setup of the thread. This does nothing while that setup still runs.
    yield* activated;
    yield* launches.prepareRun({ commandId: CommandId.make(threadId), threadId, runId });
    while (true) {
      const waited = yield* threads
        .waitForThread({ projectId, threadId, runId, timeoutMs: Duration.toMillis(WAIT_SLICE) })
        .pipe(unavailable(threadId));
      if (!waited.timedOut && waited.run !== null) return waited.run;
    }
  });

  const follow = Effect.fn("AgentRuns.follow")(function* (
    ref: AgentRunRef,
    options: { readonly timeout: Duration.Duration },
  ) {
    const { threadId } = ref;
    const run = yield* finished(ref).pipe(
      Effect.timeoutOrElse({
        duration: options.timeout,
        orElse: () => Effect.fail(new AgentRunError({ outcome: "timed-out", threadId })),
      }),
    );
    if (run.status !== "completed") {
      const { turnItems } = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemRunId: run.id,
          turnItemTypes: ["error"],
        })
        .pipe(unavailable(threadId));
      const detail = turnItems.findLast((item) => item.type === "error")?.failure.message;
      return yield* new AgentRunError({
        outcome: run.status === "failed" ? "failed" : "stopped",
        threadId,
        ...(detail === undefined ? {} : { detail }),
      });
    }
    const records = yield* threads
      .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      })
      .pipe(unavailable(threadId));
    const usage = records.providerTurns.flatMap(({ turnTokenUsage }) =>
      turnTokenUsage?.inputTokens === undefined || turnTokenUsage.outputTokens === undefined
        ? []
        : [
            turnTokenUsage.inputTokens +
              turnTokenUsage.outputTokens +
              (turnTokenUsage.otherUsage?.inputTokens ?? 0) +
              (turnTokenUsage.otherUsage?.outputTokens ?? 0),
          ],
    );
    return {
      reply: subagentResultForRun(records, run).text,
      tokens: usage.length === 0 ? null : usage.reduce((total, tokens) => total + tokens, 0),
    };
  });

  const stop = Effect.fn("AgentRuns.stop")(function* (
    ref: Pick<AgentRunRef, "threadId"> & Partial<AgentRunRef>,
    reason: string,
  ) {
    const { threadId, runId } = ref;
    const shell = yield* threads.getThreadShell(threadId).pipe(unavailable(threadId));
    if (shell === null) return;
    yield* threads
      .interruptThread({
        projectId: shell.projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:stop:${yield* Clock.currentTimeMillis}`),
        reason,
        ...(runId === undefined ? {} : { runId, followRestart: true }),
      })
      .pipe(unavailable(threadId));
  });

  return AgentRuns.of({ start, follow, stop });
});

export const layer = Layer.effect(AgentRuns, make);
