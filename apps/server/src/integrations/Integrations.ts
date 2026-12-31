import {
  IntegrationRequestError,
  type IntegrationListResult,
} from "@notcodex/contracts/integrations/base";
import type {
  IntegrationListRunsInput,
  IntegrationListRunsResult,
  IntegrationRequestId,
  IntegrationRun,
  IntegrationRunDetail,
  IntegrationRunId,
} from "@notcodex/contracts/integrations/runs";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { forkParked } from "../serverActivation.ts";
import { connectors } from "./connectors.ts";
import * as IntegrationRunStore from "./IntegrationRunStore.ts";

/** What the settings page and the runs page read and change, for every integration. */
export class Integrations extends Context.Service<
  Integrations,
  {
    readonly list: Effect.Effect<IntegrationListResult>;
    readonly listRuns: (
      input: IntegrationListRunsInput,
    ) => Effect.Effect<IntegrationListRunsResult, IntegrationRequestError>;
    readonly getRun: (
      id: IntegrationRunId,
    ) => Effect.Effect<IntegrationRunDetail, IntegrationRequestError>;
    readonly cancelRun: (
      id: IntegrationRunId,
    ) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
    readonly resumeRun: (
      id: IntegrationRunId,
    ) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
    readonly retryRun: (
      id: IntegrationRunId,
      requestId: IntegrationRequestId,
    ) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
  }
>()("notcodex/integrations/Integrations") {}

const make = Effect.gen(function* () {
  const store = yield* IntegrationRunStore.IntegrationRunStore;
  const all = yield* connectors;

  const storeFailed = Effect.mapError(
    (cause: IntegrationRunStore.IntegrationRunStoreError) =>
      new IntegrationRequestError({ code: "execution-failed", reason: cause.message, cause }),
  );
  const find = Effect.fn("Integrations.find")(function* (id: IntegrationRunId) {
    const run = yield* store.get(id).pipe(storeFailed);
    if (Option.isNone(run)) {
      return yield* new IntegrationRequestError({
        code: "not-found",
        reason: "This run does not exist. Runs are deleted 90 days after they end.",
      });
    }
    const connector = all.find((candidate) => candidate.id === run.value.source);
    if (connector === undefined) {
      return yield* new IntegrationRequestError({
        code: "not-allowed",
        reason: "This server does not have the integration that started the run.",
      });
    }
    return { run: run.value, connector };
  });

  yield* forkParked(
    store.prune.pipe(
      Effect.flatMap((runs) =>
        Effect.forEach(
          all,
          (connector) => connector.forget(runs.filter((run) => run.source === connector.id)),
          { discard: true },
        ),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Could not delete old integration runs", { cause }),
      ),
      Effect.repeat(Schedule.spaced(Duration.days(1))),
    ),
  );

  return Integrations.of({
    list: Effect.forEach(all, (connector) => connector.describe).pipe(
      Effect.map((integrations) => ({ integrations })),
    ),
    listRuns: Effect.fn("Integrations.listRuns")((input) => store.list(input).pipe(storeFailed)),
    getRun: Effect.fn("Integrations.getRun")(function* (id) {
      const { run, connector } = yield* find(id);
      return { run, ...(yield* connector.detail(run)) };
    }),
    cancelRun: Effect.fn("Integrations.cancelRun")(function* (id) {
      const { run, connector } = yield* find(id);
      return yield* connector.cancel(run);
    }),
    resumeRun: Effect.fn("Integrations.resumeRun")(function* (id) {
      const { run, connector } = yield* find(id);
      return yield* connector.resume(run);
    }),
    retryRun: Effect.fn("Integrations.retryRun")(function* (id, requestId) {
      const { run, connector } = yield* find(id);
      return yield* connector.retry(run, requestId);
    }),
  });
});

export const layer = Layer.effect(Integrations, make);
