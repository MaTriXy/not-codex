import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

interface Call {
  readonly batch: string;
  readonly eligible: boolean;
  readonly startedAt: number;
  wake?: Deferred.Deferred<void>;
  moved?: boolean;
}

// A block index can be reused by a nested agent or the next assistant message.
// Only a root assistant snapshot supplies both the batch ID and final tool input.
export function makeClaudeSteerMoves(options: {
  readonly scope: Scope.Scope;
  readonly pending: () => "direct" | "delayed" | undefined;
  readonly move: (toolUseId: string) => Promise<boolean>;
}) {
  const unresolved = new Map<string, Call>();
  let streaming = false;

  // Earlier calls may be prerequisites of later ones, including reads.
  const latestByBatch = () => {
    const last = new Map<string, string>();
    for (const [id, call] of unresolved) last.set(call.batch, id);
    return last;
  };

  const schedule = Effect.fnUntraced(function* () {
    const pending = options.pending();
    if (!pending || streaming || !unresolved.size) return;
    for (const id of latestByBatch().values()) {
      const call = unresolved.get(id);
      if (!call?.eligible || call.moved) continue;
      if (call.wake) {
        if (pending === "direct") yield* Deferred.succeed(call.wake, undefined);
        continue;
      }

      const wake = yield* Deferred.make<void>();
      call.wake = wake;
      const delay = call.startedAt + 3000 - (yield* Clock.currentTimeMillis);
      const wait =
        pending === "direct" || delay <= 0
          ? Effect.void
          : Deferred.await(wake).pipe(Effect.timeoutOption(delay));
      const attempt = Effect.gen(function* () {
        if (!options.pending() || streaming || unresolved.get(id) !== call) return;
        if (latestByBatch().get(call.batch) !== id) return;
        const moved = yield* Effect.tryPromise(() => options.move(id));
        if (moved) call.moved = true;
        return moved;
      });
      // The CLI can show the tool before registering its background task.
      // A control request failure must never cause the prompt to be resent.
      yield* wait.pipe(
        Effect.andThen(
          attempt.pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              while: (moved) => moved === false,
            }),
            Effect.timeoutOption("15 seconds"),
          ),
        ),
        Effect.catch(() =>
          Effect.logDebug("Claude could not move the active tool to the background."),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            delete call.wake;
          }),
        ),
        Effect.forkIn(options.scope),
      );
    }
  });

  const snapshot = Effect.fnUntraced(function* (
    message: Extract<SDKMessage, { type: "assistant" }>,
  ) {
    const { content, id: batch } = message.message;
    if (!batch || !Array.isArray(content)) return;
    const startedAt = yield* Clock.currentTimeMillis;
    for (const block of content) {
      if (
        block.type !== "tool_use" &&
        block.type !== "server_tool_use" &&
        block.type !== "mcp_tool_use"
      )
        continue;
      if (typeof block.id !== "string" || !block.id || unresolved.has(block.id)) continue;
      const input = block.input;
      unresolved.set(block.id, {
        batch,
        startedAt,
        eligible:
          block.type === "tool_use" &&
          ["Bash", "PowerShell", "Task", "Agent"].includes(block.name) &&
          typeof input === "object" &&
          input !== null &&
          Reflect.get(input, "run_in_background") !== true,
      });
    }
    yield* schedule();
  });

  const observe = (message: SDKMessage) => {
    if (message.type === "assistant" && !message.parent_tool_use_id) return snapshot(message);
    if (message.type === "stream_event" && !message.parent_tool_use_id) {
      if (message.event.type === "message_start") streaming = true;
      if (message.event.type === "message_stop") {
        streaming = false;
        return schedule();
      }
    }
    return Effect.void;
  };
  return {
    observe,
    schedule,
    finish: (id: string | undefined) => {
      if (id) unresolved.delete(id);
    },
  };
}
