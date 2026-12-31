import type {
  IntegrationDescriptor,
  IntegrationId,
  IntegrationRequestError,
} from "@notcodex/contracts/integrations/base";
import type {
  IntegrationRequestId,
  IntegrationRun,
  IntegrationRunDetail,
} from "@notcodex/contracts/integrations/runs";
import type * as Effect from "effect/Effect";

/** What one integration gives to the shared pages: its state, and what its runs can do. */
export interface IntegrationConnector {
  readonly id: IntegrationId;
  readonly describe: Effect.Effect<IntegrationDescriptor>;
  readonly detail: (
    run: IntegrationRun,
  ) => Effect.Effect<Omit<IntegrationRunDetail, "run">, IntegrationRequestError>;
  readonly cancel: (run: IntegrationRun) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
  readonly resume: (run: IntegrationRun) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
  readonly retry: (
    run: IntegrationRun,
    requestId: IntegrationRequestId,
  ) => Effect.Effect<IntegrationRun, IntegrationRequestError>;
  /** Removes files and secrets of runs that are past their retention time. */
  readonly forget: (runs: ReadonlyArray<IntegrationRun>) => Effect.Effect<void>;
}
