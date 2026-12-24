import { OrchestrationGetSnapshotError } from "@notcodex/contracts";
import * as Effect from "effect/Effect";
import * as Pull from "effect/Pull";
import * as Stream from "effect/Stream";

// A socket can keep answering probes after an individual subscription stalls.
// Only time the initial replay. A synchronized live thread can be idle indefinitely.
export function requireReplayCompletion<A extends { readonly kind: string }, E>(
  stream: Stream.Stream<A, E>,
  input: { readonly requestCompletionMarker?: boolean },
) {
  if (!input.requestCompletionMarker) return stream;
  return Stream.transformPull(stream, (pull) =>
    Effect.sync(() => {
      let waiting = true;
      const replay = pull.pipe(
        Pull.catchDone(() =>
          Effect.fail(
            new OrchestrationGetSnapshotError({
              message: "The subscription ended during synchronization.",
            }),
          ),
        ),
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () =>
            Effect.fail(
              new OrchestrationGetSnapshotError({
                message: "The subscription timed out during synchronization.",
              }),
            ),
        }),
        Effect.map((items) => {
          if (
            items.some(
              (item) =>
                item.kind === "synchronized" ||
                item.kind === "thread-missing" ||
                item.kind === "snapshot-required",
            )
          )
            waiting = false;
          return items;
        }),
      );
      return Effect.suspend(
        (): Pull.Pull<readonly [A, ...A[]], E | OrchestrationGetSnapshotError, void> =>
          waiting ? replay : pull,
      );
    }),
  );
}
