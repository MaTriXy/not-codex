import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { IntegrationId } from "./base.ts";

export const IntegrationRunState = Schema.Literals([
  "queued",
  "running",
  /** Waits for a person to approve the next part. */
  "waiting",
  /** The server stopped while the run was active. It can continue from its journal. */
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
]);
export type IntegrationRunState = typeof IntegrationRunState.Type;

const FINISHED_STATES: ReadonlySet<IntegrationRunState> = new Set([
  "succeeded",
  "failed",
  "cancelled",
]);
export const isFinishedIntegrationRun = (run: { readonly state: IntegrationRunState }) =>
  FINISHED_STATES.has(run.state);

/** Used in file and secret names, so it holds no separator. */
export const IntegrationRunId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(160),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);
export type IntegrationRunId = typeof IntegrationRunId.Type;

/** A client makes one id for each launch, so that sending it twice starts one run. */
export const IntegrationRequestId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(120),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);
export type IntegrationRequestId = typeof IntegrationRequestId.Type;

export const IntegrationRunEventKind = Schema.Literals([
  "queued",
  "started",
  "resumed",
  "waiting",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
]);
export type IntegrationRunEventKind = typeof IntegrationRunEventKind.Type;

export const IntegrationRunEvent = Schema.Struct({
  kind: IntegrationRunEventKind,
  occurredAt: IsoDateTime,
});
export type IntegrationRunEvent = typeof IntegrationRunEvent.Type;

export const IntegrationRunVerification = Schema.Struct({
  score: Schema.NullOr(Schema.Number),
  engineVersion: TrimmedNonEmptyString,
  warningCount: NonNegativeInt,
});
export type IntegrationRunVerification = typeof IntegrationRunVerification.Type;

/**
 * The stored record of a run. It keeps only short text that is safe to show. Inputs, specs and
 * credentials stay on the server and are not part of it.
 */
export const IntegrationRun = Schema.Struct({
  id: IntegrationRunId,
  source: IntegrationId,
  title: Schema.String.check(Schema.isMaxLength(500)),
  state: IntegrationRunState,
  projectId: Schema.NullOr(ProjectId),
  /** The run that this one retries. */
  parentRunId: Schema.NullOr(IntegrationRunId),
  attempt: NonNegativeInt,
  threadIds: Schema.Array(ThreadId).check(Schema.isMaxLength(100)),
  output: Schema.NullOr(Schema.String.check(Schema.isMaxLength(16_384))),
  failure: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  /** What a waiting run asks a person to approve. */
  waitingFor: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_096))),
  verification: Schema.NullOr(IntegrationRunVerification),
  timeline: Schema.Array(IntegrationRunEvent).check(Schema.isMaxLength(100)),
  createdAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type IntegrationRun = typeof IntegrationRun.Type;

export const IntegrationRunCursor = Schema.Struct({
  createdAt: IsoDateTime,
  id: IntegrationRunId,
});
export type IntegrationRunCursor = typeof IntegrationRunCursor.Type;

export const IntegrationListRunsInput = Schema.Struct({
  source: Schema.optionalKey(IntegrationId),
  state: Schema.optionalKey(IntegrationRunState),
  projectId: Schema.optionalKey(ProjectId),
  cursor: Schema.optionalKey(IntegrationRunCursor),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(50)),
  ),
});
export type IntegrationListRunsInput = typeof IntegrationListRunsInput.Type;

export const IntegrationListRunsResult = Schema.Struct({
  runs: Schema.Array(IntegrationRun),
  nextCursor: Schema.NullOr(IntegrationRunCursor),
});
export type IntegrationListRunsResult = typeof IntegrationListRunsResult.Type;

export const IntegrationRunInput = Schema.Struct({ id: IntegrationRunId });
export type IntegrationRunInput = typeof IntegrationRunInput.Type;

export const IntegrationRunOperation = Schema.Literals(["cancel", "resume", "retry"]);
export type IntegrationRunOperation = typeof IntegrationRunOperation.Type;

/** What a run does now, and what a person can do with it. */
export const IntegrationRunDetail = Schema.Struct({
  run: IntegrationRun,
  /** Set while this server process works on the run. */
  live: Schema.NullOr(
    Schema.Struct({
      agentCallsStarted: NonNegativeInt,
      agentCallsCompleted: NonNegativeInt,
      activeThreadId: Schema.NullOr(ThreadId),
      /** The active thread waits for an approval or an answer. */
      needsAnswer: Schema.Boolean,
      /** Set while the run sleeps. */
      wakesAt: Schema.NullOr(IsoDateTime),
    }),
  ),
  operations: Schema.Array(IntegrationRunOperation),
});
export type IntegrationRunDetail = typeof IntegrationRunDetail.Type;

export const IntegrationRetryRunInput = Schema.Struct({
  id: IntegrationRunId,
  requestId: IntegrationRequestId,
});
export type IntegrationRetryRunInput = typeof IntegrationRetryRunInput.Type;

export const IntegrationRunResult = Schema.Struct({ run: IntegrationRun });
export type IntegrationRunResult = typeof IntegrationRunResult.Type;
