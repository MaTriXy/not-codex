import { parseSemver } from "@notcodex/shared/semver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

// The RPC accepts a steer. Only a matching userMessage proves Codex read it.
// Keep this state local to one root session, after child notification routing.
export function makeCodexSteerReceipts() {
  const pending = new Map<string, Map<string, Deferred.Deferred<boolean>>>();
  let supported = false;
  function initialize(userAgent: string) {
    const version = parseSemver(/\/(\S+)/u.exec(userAgent)?.[1] ?? "");
    supported = !!version && (version.major > 0 || version.minor >= 166);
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
    if (item.type === "userMessage" && item.clientId) pending.get(turnId)?.delete(item.clientId);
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
    const unread: string[] = [];
    for (const [id, accepted] of messages) {
      if (
        yield* Deferred.await(accepted).pipe(
          Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }),
        )
      )
        unread.push(id);
    }
    return unread.length ? unread : undefined;
  });
  return { initialize, track, record, complete };
}
