import { supportsCodexVersion } from "./CodexVersion.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

// The RPC accepts a steer. Only a matching userMessage proves Codex read it.
// Keep this state local to one root session, after child notification routing.
export function makeCodexSteerReceipts() {
  const pending = new Map<string, Map<string, Deferred.Deferred<boolean> | "read">>();
  let supported = false;
  function initialize(userAgent: string) {
    supported = supportsCodexVersion(userAgent, 166);
  }

  const track = <E, R>(
    turnId: string,
    clientId: string,
    request: Effect.Effect<{ readonly turnId: string }, E, R>,
  ) =>
    Effect.gen(function* () {
      if (!supported) return yield* request;
      const accepted = yield* Deferred.make<boolean>();
      let messages = pending.get(turnId);
      if (!messages) {
        messages = new Map();
        pending.set(turnId, messages);
      }
      messages.set(clientId, accepted);
      return yield* request.pipe(
        Effect.onExit((result) => {
          const ok = Exit.isSuccess(result) && result.value.turnId === turnId;
          if (!ok) messages.delete(clientId);
          return Deferred.succeed(accepted, ok);
        }),
      );
    });

  function record(
    turnId: string,
    item: { readonly type: string; readonly clientId?: string | null },
  ) {
    const messages = pending.get(turnId);
    if (item.type === "userMessage" && item.clientId && messages?.has(item.clientId))
      messages.set(item.clientId, "read");
  }

  const complete = Effect.fn("CodexSteerReceipts.complete")(function* (turn: {
    readonly id: string;
    readonly status: string;
    readonly items: readonly { readonly type: string; readonly clientId?: string | null }[];
  }) {
    const messages = pending.get(turn.id);
    if (!messages) return;
    for (const item of turn.items) record(turn.id, item);
    pending.delete(turn.id);
    if (!["completed", "interrupted", "failed"].includes(turn.status)) return;
    // The RPC reader runs independently of notification delivery. If the
    // reply is lost, leave delivery uncertain instead of retrying blindly.
    const read: string[] = [];
    const unread: string[] = [];
    for (const [id, accepted] of messages) {
      if (accepted === "read") {
        read.push(id);
        continue;
      }
      if (
        yield* Deferred.await(accepted).pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }),
        )
      )
        unread.push(id);
    }
    if (read.length || unread.length)
      return {
        ...(read.length ? { readSteerIds: read } : {}),
        ...(unread.length ? { unreadSteerIds: unread } : {}),
      };
  });
  return { initialize, track, record, complete };
}
