import * as Effect from "effect/Effect";
import type { SubscriptionReplay } from "../src/persistence/Services/OrchestrationEventStore.ts";

export const snapshotOnlyReplay: SubscriptionReplay = {
  replayShell: () => Effect.succeed(undefined),
  replayThread: () => Effect.succeed(undefined),
};
